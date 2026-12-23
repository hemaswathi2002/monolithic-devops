/**
 * Thin typed fetch wrapper. Response types mirror the backend's OpenAPI contract (/docs/json).
 * No shared code package exists: the HTTP contract is the only thing the two sides share.
 */

export const API_BASE = '/api/v1';

/** Mirrors the backend ErrorResponse schema. */
export interface ApiErrorBody {
  error: { code: string; message: string; requestId: string; details?: unknown };
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId: string | null,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** Field-level messages from a 400 VALIDATION_ERROR, keyed by field name (e.g. { password: "..." }). */
  get fieldErrors(): Record<string, string> {
    const result: Record<string, string> = {};
    if (this.code !== 'VALIDATION_ERROR' || !Array.isArray(this.details)) return result;
    for (const item of this.details as unknown[]) {
      if (typeof item !== 'object' || item === null) continue;
      const { path, message } = item as { path?: unknown; message?: unknown };
      if (typeof path !== 'string' || typeof message !== 'string') continue;
      const field = path.replace(/^\//, '').split('/')[0] ?? '';
      if (field && !(field in result)) result[field] = message;
    }
    return result;
  }
}

function isApiErrorBody(value: unknown): value is ApiErrorBody {
  return (
    typeof value === 'object' &&
    value !== null &&
    'error' in value &&
    typeof (value as { error: unknown }).error === 'object'
  );
}

/** Set by the session module. Kept as hooks so this file does not import React or session state. */
interface AuthHooks {
  getAccessToken: () => string | null;
  /** Refreshes the session. Resolves true if a new access token is available. */
  refresh: () => Promise<boolean>;
}
let authHooks: AuthHooks | null = null;
export function configureAuth(hooks: AuthHooks): void {
  authHooks = hooks;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  /** Send the access token, and on a 401 refresh the session once and retry. */
  auth?: boolean;
  /** Extra request headers (e.g. X-Cart-Token for guest carts). */
  headers?: Record<string, string>;
  /** Return the parsed body even for these non-2xx statuses (e.g. 503 from /health/ready). */
  acceptStatuses?: readonly number[];
}

function send(path: string, options: RequestOptions, token: string | null): Promise<Response> {
  const headers: Record<string, string> = { Accept: 'application/json', ...options.headers };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  const init: RequestInit = {
    method: options.method ?? 'GET',
    headers,
    credentials: 'same-origin', // the refresh cookie is first-party and httpOnly
  };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  if (options.signal) init.signal = options.signal;
  return fetch(`${API_BASE}${path}`, init);
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const useAuth = options.auth ?? false;
  let res = await send(path, options, useAuth ? (authHooks?.getAccessToken() ?? null) : null);

  if (res.status === 401 && useAuth && authHooks && (await authHooks.refresh())) {
    res = await send(path, options, authHooks.getAccessToken());
  }

  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }

  if (res.ok || options.acceptStatuses?.includes(res.status)) return data as T;

  if (isApiErrorBody(data)) {
    throw new ApiError(res.status, data.error.code, data.error.message, data.error.requestId, data.error.details);
  }
  throw new ApiError(res.status, 'HTTP_ERROR', `Request failed with status ${res.status}`, res.headers.get('x-request-id'));
}
