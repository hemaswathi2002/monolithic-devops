import { withTimeout } from '../../shared/async.js';
import type { Logger } from '../../shared/logger.js';

export interface DependencyCheck {
  name: string;
  check: () => Promise<void>;
}

export interface CheckResult {
  status: 'up' | 'down';
  latencyMs: number;
}

export interface ReadinessReport {
  ready: boolean;
  checks: Record<string, CheckResult>;
}

/**
 * Liveness:  is the process able to serve HTTP at all? It checks no dependencies, so a database
 *            outage never makes an orchestrator restart healthy pods.
 * Readiness: can this instance do useful work right now? It checks PostgreSQL and Redis in
 *            parallel, each with its own timeout.
 */
export class HealthService {
  constructor(
    private readonly checks: readonly DependencyCheck[],
    private readonly options: { timeoutMs?: number; logger?: Logger } = {},
  ) {}

  async readiness(): Promise<ReadinessReport> {
    const timeoutMs = this.options.timeoutMs ?? 2_000;

    const entries = await Promise.all(
      this.checks.map(async ({ name, check }): Promise<[string, CheckResult]> => {
        const startedAt = performance.now();
        try {
          await withTimeout(check(), timeoutMs, `${name} readiness check`);
          return [name, { status: 'up', latencyMs: Math.round(performance.now() - startedAt) }];
        } catch (err) {
          // Details are logged, never returned: the endpoint must not leak hosts or internal errors.
          this.options.logger?.warn({ err, dependency: name }, 'readiness check failed');
          return [name, { status: 'down', latencyMs: Math.round(performance.now() - startedAt) }];
        }
      }),
    );

    const checks = Object.fromEntries(entries);
    return { ready: entries.every(([, result]) => result.status === 'up'), checks };
  }
}
