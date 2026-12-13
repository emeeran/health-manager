//! Content-addressable, encrypted file store (port of `app/core/storage.py`
//! and `thumbnails.py`), same layout on disk:
//!
//! - `files/<h[:2]>/<sha256-of-plaintext><ext>` holding a Fernet token;
//! - `thumbnails/<hash>.webp` (plaintext, 300 px box), cached.
//!
//! PDFs render with hayro (pure Rust, so it builds for Android) at the same
//! 96 dpi the desktop's PyMuPDF uses.

use std::path::{Path, PathBuf};

use axum::http::StatusCode;
use sha2::{Digest, Sha256};

use crate::crypto::Cipher;
use crate::error::{ApiError, ApiResult};

pub const THUMBNAIL_SIZE: u32 = 300;
pub const PAGE_RENDER_DPI: f32 = 96.0;

pub fn ext_for(mime: &str) -> Option<&'static str> {
    match mime {
        "application/pdf" => Some(".pdf"),
        "image/jpeg" => Some(".jpg"),
        "image/png" => Some(".png"),
        "image/webp" => Some(".webp"),
        _ => None,
    }
}

fn magic_ok(data: &[u8], mime: &str) -> bool {
    match mime {
        "application/pdf" => data.starts_with(b"%PDF-"),
        "image/jpeg" => data.starts_with(b"\xff\xd8\xff"),
        "image/png" => data.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/webp" => data.len() >= 12 && &data[..4] == b"RIFF" && &data[8..12] == b"WEBP",
        _ => false,
    }
}

pub struct Stored {
    pub content_hash: String,
    pub rel_path: String,
    pub size: i64,
    pub mime: String,
    pub ext: &'static str,
}

pub fn validate_size(data: &[u8], max_mb: u64) -> ApiResult<()> {
    if data.len() as u64 > max_mb * 1024 * 1024 {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            format!("File exceeds {max_mb} MB limit"),
        ));
    }
    Ok(())
}

/// Validate (size, allowed type, magic bytes) and persist; identical
/// content is written once.
pub fn save_bytes(root: &Path, cipher: &Cipher, data: &[u8], mime: &str, max_mb: u64) -> ApiResult<Stored> {
    validate_size(data, max_mb)?;
    let Some(ext) = ext_for(mime) else {
        return Err(ApiError::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, format!("Unsupported type: {mime}")));
    };
    if !magic_ok(data, mime) {
        return Err(ApiError::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, "File content does not match its type"));
    }
    let content_hash: String = Sha256::digest(data).iter().map(|b| format!("{b:02x}")).collect();
    let rel_path = format!("files/{}/{content_hash}{ext}", &content_hash[..2]);
    let dest = root.join(&rel_path);
    if !dest.exists() {
        let parent = dest.parent().expect("sharded path has a parent");
        std::fs::create_dir_all(parent).map_err(|e| ApiError::Internal(format!("mkdir: {e}")))?;
        write_atomic(&dest, &cipher.encrypt_bytes(data))?;
    }
    Ok(Stored { content_hash, rel_path, size: data.len() as i64, mime: mime.to_string(), ext })
}

fn write_atomic(dest: &Path, bytes: &[u8]) -> ApiResult<()> {
    let tmp = dest.with_extension("tmp");
    std::fs::write(&tmp, bytes)
        .and_then(|_| std::fs::rename(&tmp, dest))
        .map_err(|e| ApiError::Internal(format!("write {}: {e}", dest.display())))
}

fn valid_rel_path(p: &str) -> bool {
    let Some(rest) = p.strip_prefix("files/") else { return false };
    let Some((shard, name)) = rest.split_once('/') else { return false };
    let Some((hash, ext)) = name.split_once('.') else { return false };
    let hex = |s: &str| s.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f'));
    shard.len() == 2
        && hex(shard)
        && hash.len() == 64
        && hex(hash)
        && !ext.is_empty()
        && ext.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
}

/// Decrypt a stored file; the path must match the store layout.
pub fn read_plaintext(root: &Path, cipher: &Cipher, rel_path: &str) -> ApiResult<Vec<u8>> {
    if !valid_rel_path(rel_path) {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "Invalid file path"));
    }
    let path = root.join(rel_path);
    let raw = std::fs::read(&path).map_err(|_| ApiError::not_found("File missing from store"))?;
    cipher
        .decrypt_bytes(&raw)
        .ok_or_else(|| ApiError::Internal(format!("{rel_path}: not decryptable with any known key")))
}

pub fn thumbnail_path(root: &Path, content_hash: &str) -> PathBuf {
    root.join("thumbnails").join(format!("{content_hash}.webp"))
}

fn to_webp_thumb(img: image::DynamicImage) -> ApiResult<Vec<u8>> {
    let rgb = image::DynamicImage::ImageRgb8(img.to_rgb8());
    // PIL's thumbnail(): shrink to fit the box, never enlarge.
    let thumb = if rgb.width() > THUMBNAIL_SIZE || rgb.height() > THUMBNAIL_SIZE {
        rgb.thumbnail(THUMBNAIL_SIZE, THUMBNAIL_SIZE)
    } else {
        rgb
    };
    let mut out = std::io::Cursor::new(Vec::new());
    thumb
        .write_to(&mut out, image::ImageFormat::WebP)
        .map_err(|e| ApiError::Internal(format!("webp encode: {e}")))?;
    Ok(out.into_inner())
}

fn pdf_err() -> ApiError {
    ApiError::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, "Not a readable PDF")
}

/// Render a 0-based PDF page to PNG bytes at [`PAGE_RENDER_DPI`].
pub fn render_pdf_page(data: Vec<u8>, page_number: i64) -> ApiResult<Vec<u8>> {
    use hayro::hayro_interpret::InterpreterSettings;
    use hayro::vello_cpu::color::palette::css::WHITE;
    use hayro::{PixmapSettings, RenderCache, RenderSettings};

    let pdf = hayro::hayro_syntax::Pdf::new(data).map_err(|_| pdf_err())?;
    let pages = pdf.pages();
    let count = pages.len() as i64;
    if page_number < 0 || page_number >= count {
        return Err(ApiError::not_found(format!("Page {page_number} out of range (0..{})", count - 1)));
    }
    let scale = PAGE_RENDER_DPI / 72.0;
    let pixmap = hayro::render(
        &pages[page_number as usize],
        &RenderCache::new(),
        &InterpreterSettings::default(),
        &RenderSettings::default(),
        &PixmapSettings { x_scale: scale, y_scale: scale, bg_color: WHITE },
    );
    pixmap.into_png().map_err(|e| ApiError::Internal(format!("png encode: {e}")))
}

/// Cached thumbnail, generated on first request (write-then-rename).
pub fn get_or_create_thumbnail(root: &Path, cipher: &Cipher, content_hash: &str, rel_path: &str) -> ApiResult<Vec<u8>> {
    let cached = thumbnail_path(root, content_hash);
    if let Ok(bytes) = std::fs::read(&cached) {
        return Ok(bytes);
    }
    let data = read_plaintext(root, cipher, rel_path)?;
    let img = if rel_path.ends_with(".pdf") {
        let png = render_pdf_page(data, 0)?;
        image::load_from_memory_with_format(&png, image::ImageFormat::Png)
    } else {
        image::load_from_memory(&data)
    }
    .map_err(|e| ApiError::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, format!("Cannot decode image: {e}")))?;
    let thumb = to_webp_thumb(img)?;
    std::fs::create_dir_all(cached.parent().expect("has parent"))
        .map_err(|e| ApiError::Internal(format!("mkdir thumbnails: {e}")))?;
    write_atomic(&cached, &thumb)?;
    Ok(thumb)
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "cw_0x689RpI-jtRR7oE8h_eQsKImvJapLeSbXpwF4e4=";

    fn png_bytes(w: u32, h: u32) -> Vec<u8> {
        let img = image::RgbImage::from_pixel(w, h, image::Rgb([200, 30, 30]));
        let mut out = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(img).write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    #[test]
    fn store_dedups_encrypts_and_thumbnails() {
        let root = std::env::temp_dir().join(format!("hm-store-{}", uuid::Uuid::new_v4().simple()));
        let cipher = Cipher::new(KEY, "s").unwrap();
        let data = png_bytes(640, 320);
        let a = save_bytes(&root, &cipher, &data, "image/png", 25).unwrap();
        let b = save_bytes(&root, &cipher, &data, "image/png", 25).unwrap();
        assert_eq!(a.rel_path, b.rel_path);
        let on_disk = std::fs::read(root.join(&a.rel_path)).unwrap();
        assert!(on_disk.starts_with(b"gAAAAA"));
        assert_eq!(read_plaintext(&root, &cipher, &a.rel_path).unwrap(), data);
        let thumb = get_or_create_thumbnail(&root, &cipher, &a.content_hash, &a.rel_path).unwrap();
        let t = image::load_from_memory(&thumb).unwrap();
        assert_eq!((t.width(), t.height()), (300, 150));
        assert!(save_bytes(&root, &cipher, b"not a png", "image/png", 25).is_err());
        assert!(save_bytes(&root, &cipher, &data, "text/plain", 25).is_err());
        assert!(read_plaintext(&root, &cipher, "../etc/passwd").is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn renders_a_minimal_pdf() {
        let pdf = b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n\
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n\
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 144 72]>>endobj\n\
trailer<</Root 1 0 R>>\n%%EOF\n";
        let png = render_pdf_page(pdf.to_vec(), 0).unwrap();
        let img = image::load_from_memory(&png).unwrap();
        assert_eq!((img.width(), img.height()), (192, 96));
        assert!(render_pdf_page(pdf.to_vec(), 1).is_err());
        assert!(render_pdf_page(b"%PDF-garbage".to_vec(), 0).is_err());
    }
}
