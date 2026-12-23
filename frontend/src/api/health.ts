import { apiRequest } from './client';

/** Mirrors GET /api/v1/health/ready in the backend OpenAPI contract. */
export interface ReadyResponse {
  status: 'ready' | 'not_ready';
  checks: Record<string, { status: 'up' | 'down'; latencyMs: number }>;
}

export function fetchReadiness(signal?: AbortSignal): Promise<ReadyResponse> {
  return apiRequest<ReadyResponse>('/health/ready', { acceptStatuses: [503], ...(signal ? { signal } : {}) });
}
