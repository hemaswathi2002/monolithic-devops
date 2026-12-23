import { apiRequest, ApiError, configureAuth } from '../api/client';
import type { AuthResponse, User } from '../api/types';

/**
 * Session state outside React, so the API client can use it.
 *
 * Security model:
 *  - The access token (15 min) lives only in this module's memory. It is never written to
 *    localStorage/sessionStorage, so XSS cannot read it from storage and a reload drops it.
 *  - The refresh token is an httpOnly cookie that JavaScript cannot read. On page load the app
 *    calls POST /auth/refresh to restore the session from that cookie.
 *  - Refresh tokens rotate on every use and the server treats reuse as theft, so two refreshes
 *    must never run at once. `refreshSession` is single-flight to guarantee that.
 */

export type SessionState =
  | { status: 'loading' }
  | { status: 'anonymous' }
  | { status: 'authenticated'; user: User; accessToken: string };

let state: SessionState = { status: 'loading' };
const listeners = new Set<() => void>();

function setState(next: SessionState): void {
  state = next;
  listeners.forEach((listener) => listener());
}

export const getSessionState = (): SessionState => state;

export function subscribeSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function applyAuth(response: AuthResponse): void {
  setState({ status: 'authenticated', user: response.user, accessToken: response.accessToken });
}

let refreshInFlight: Promise<boolean> | null = null;

/** Single-flight: concurrent callers (React StrictMode, parallel 401s) share one network call. */
export function refreshSession(): Promise<boolean> {
  refreshInFlight ??= (async () => {
    try {
      applyAuth(await apiRequest<AuthResponse>('/auth/refresh', { method: 'POST' }));
      return true;
    } catch (err) {
      // A 401 means the session is really gone. A network error keeps whatever we had.
      if ((err instanceof ApiError && err.status === 401) || state.status === 'loading') {
        setState({ status: 'anonymous' });
      }
      return false;
    }
  })().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

configureAuth({
  getAccessToken: () => (state.status === 'authenticated' ? state.accessToken : null),
  refresh: refreshSession,
});

let initialised: Promise<boolean> | null = null;
/** Restores a session from the refresh cookie once at startup. Safe to call repeatedly. */
export function initSession(): Promise<boolean> {
  initialised ??= refreshSession();
  return initialised;
}

export async function login(email: string, password: string): Promise<void> {
  applyAuth(await apiRequest<AuthResponse>('/auth/login', { method: 'POST', body: { email, password } }));
}

export async function register(email: string, password: string, fullName: string): Promise<void> {
  applyAuth(await apiRequest<AuthResponse>('/auth/register', { method: 'POST', body: { email, password, fullName } }));
}

export async function logout(): Promise<void> {
  try {
    await apiRequest<void>('/auth/logout', { method: 'POST' });
  } finally {
    // Even if the request failed, drop local state: the user asked to sign out.
    setState({ status: 'anonymous' });
  }
}

export function setCurrentUser(user: User): void {
  if (state.status === 'authenticated') setState({ ...state, user });
}
