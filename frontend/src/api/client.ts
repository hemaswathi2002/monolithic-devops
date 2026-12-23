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
}

function isApiErrorBody(value: unknown): value is ApiErrorBody {
  return (
    typeof value === 'object' &&
    value !== null &&
    'error' in value &&
    typeof (value as { error: unknown }).error === 'object'
  );
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  /** Return the parsed body even for these non-2xx statuses (e.g. 503 from /health/ready). */
  acceptStatuses?: readonly number[];
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const init: RequestInit = {
    method: options.method ?? 'GET',
    headers: { Accept: 'application/json', ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    credentials: 'same-origin',
  };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  if (options.signal) init.signal = options.signal;

  const res = await fetch(`${API_BASE}${path}`, init);
  const text = await res.text();
  const data: unknown = text ? JSON.parse(text) : undefined;

  if (res.ok || options.acceptStatuses?.includes(res.status)) return data as T;

  if (isApiErrorBody(data)) {
    throw new ApiError(res.status, data.error.code, data.error.message, data.error.requestId, data.error.details);
  }
  throw new ApiError(res.status, 'HTTP_ERROR', `Request failed with status ${res.status}`, res.headers.get('x-request-id'));
}
