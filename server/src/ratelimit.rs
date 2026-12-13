//! In-memory sliding-window limiter (port of `SlidingWindowRateLimiter`
//! in `app/core/middleware.py`), used for per-username login attempts.

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub struct SlidingWindow {
    limit: usize,
    window: Duration,
    hits: Mutex<HashMap<String, VecDeque<Instant>>>,
}

impl SlidingWindow {
    pub fn new(limit: usize, window: Duration) -> Self {
        SlidingWindow {
            limit,
            window,
            hits: Mutex::new(HashMap::new()),
        }
    }

    /// Ok when allowed (the hit is recorded), Err(retry_after_seconds) when not.
    pub fn check(&self, key: &str) -> Result<(), u64> {
        self.check_at(key, Instant::now())
    }

    fn check_at(&self, key: &str, now: Instant) -> Result<(), u64> {
        let mut map = self.hits.lock().unwrap();
        if map.len() > 10_000 {
            map.retain(|_, q| {
                q.back()
                    .is_some_and(|t| now.duration_since(*t) < self.window)
            });
        }
        let q = map.entry(key.to_string()).or_default();
        while q
            .front()
            .is_some_and(|t| now.duration_since(*t) >= self.window)
        {
            q.pop_front();
        }
        if q.len() >= self.limit {
            let oldest = *q.front().expect("non-empty when at limit");
            let left = self.window.saturating_sub(now.duration_since(oldest));
            return Err(left.as_secs() + 1);
        }
        q.push_back(now);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_after_limit_until_window_passes() {
        let rl = SlidingWindow::new(3, Duration::from_secs(60));
        let t0 = Instant::now();
        for _ in 0..3 {
            assert!(rl.check_at("login:kate", t0).is_ok());
        }
        let retry = rl.check_at("login:kate", t0).unwrap_err();
        assert!((1..=61).contains(&retry));
        assert!(rl.check_at("login:someone-else", t0).is_ok());
        assert!(
            rl.check_at("login:kate", t0 + Duration::from_secs(61))
                .is_ok()
        );
    }
}
