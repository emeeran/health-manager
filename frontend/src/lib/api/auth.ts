import { apiRequest } from "../api-client";
import type { Credentials, User } from "../types/auth";

export function register(credentials: Credentials): Promise<User> {
  return apiRequest<User>("/auth/register", {
    method: "POST",
    body: credentials,
  });
}

/** Sign in; sets the auth cookies. */
export function login(credentials: Credentials): Promise<User> {
  return apiRequest<User>("/auth/login", {
    method: "POST",
    body: credentials,
  });
}

/** Whether new accounts can register (closed after the first account). */
export function getRegistrationStatus(): Promise<{ open: boolean }> {
  return apiRequest<{ open: boolean }>("/auth/registration");
}

/** The signed-in user. */
export function getMe(): Promise<User> {
  return apiRequest<User>("/auth/me");
}

export function logout(): Promise<void> {
  return apiRequest<void>("/auth/logout", { method: "POST" });
}
