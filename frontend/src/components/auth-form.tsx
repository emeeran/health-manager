import { Loader2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import useSWR from "swr";
import { getRegistrationStatus } from "../lib/api/auth";
import { AppLogo } from "./layout/app-logo";
import type { Credentials, User } from "../lib/types/auth";

interface AuthFormProps {
  mode: "login" | "register";
  onSubmit: (credentials: Credentials) => Promise<User>;
}

/** Centered card form shared by the Login and Register pages. */
export function AuthForm({ mode, onSubmit }: AuthFormProps) {
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const { data: registration } = useSWR(
    "/auth/registration",
    getRegistrationStatus,
  );
  // Unknown (loading/failed) counts as open: the server enforces it anyway.
  const registrationClosed = registration?.open === false;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit({ username, password });
      navigate("/", { replace: true });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Something went wrong. Please try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <div className="w-full max-w-sm rounded-xl border border-border bg-card p-8 shadow-sm">
        <div className="mb-6 flex flex-col items-center gap-2 text-center">
          <AppLogo className="size-10 rounded-xl" />
          <h1 className="text-lg font-semibold">
            {mode === "login" ? "Sign in" : "Create an account"}
          </h1>
          <p className="text-sm text-muted-foreground">
            Family Health Manager
          </p>
        </div>

        {mode === "register" && registrationClosed ? (
          <p
            role="alert"
            className="rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground"
          >
            Registration is closed on this instance. Ask the person who runs it
            to add you.
          </p>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <>
              <div className="space-y-1.5">
                <label htmlFor="username" className="text-sm font-medium">
                  Username
                </label>
                <input
                  id="username"
                  name="username"
                  autoComplete="username"
                  required
                  // Server validates this pattern too; declaring it here turns
                  // the raw "String should match pattern" 422 into a native,
                  // readable hint before anything is sent.
                  pattern={mode === "register" ? "[a-zA-Z0-9._-]+" : undefined}
                  title={
                    mode === "register"
                      ? "Letters, numbers, dots, dashes and underscores only"
                      : undefined
                  }
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="password" className="text-sm font-medium">
                  Password
                </label>
                <input
                  id="password"
                  name="password"
                  type="password"
                  autoComplete={
                    mode === "login" ? "current-password" : "new-password"
                  }
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring"
                />
              </div>
            </>

            {error && (
              <p
                role="alert"
                className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger"
              >
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {submitting && (
                <Loader2 className="size-4 animate-spin" aria-hidden />
              )}
              {mode === "login" ? "Sign in" : "Create account"}
            </button>
          </form>
        )}

        <p className="mt-6 text-center text-sm text-muted-foreground">
          {mode === "login" ? (
            registrationClosed ? null : (
              <>
                No account yet?{" "}
                <Link
                  to="/register"
                  className="font-medium text-primary hover:underline"
                >
                  Register
                </Link>
              </>
            )
          ) : (
            <>
              Already registered?{" "}
              <Link
                to="/login"
                className="font-medium text-primary hover:underline"
              >
                Sign in
              </Link>
            </>
          )}
        </p>
      </div>
    </div>
  );
}
