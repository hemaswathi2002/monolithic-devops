import { describe, expect, it } from 'vitest';
import { HealthService } from './health.service.js';

const ok = () => Promise.resolve();
const fail = () => Promise.reject(new Error('connect ECONNREFUSED 10.0.0.5:5432'));
const hang = () => new Promise<void>(() => undefined);

describe('HealthService.readiness', () => {
  it('is ready when every dependency is up', async () => {
    const report = await new HealthService([
      { name: 'postgres', check: ok },
      { name: 'redis', check: ok },
    ]).readiness();

    expect(report.ready).toBe(true);
    expect(report.checks.postgres?.status).toBe('up');
    expect(report.checks.redis?.status).toBe('up');
  });

  it('is not ready when one dependency fails, and reports which one', async () => {
    const report = await new HealthService([
      { name: 'postgres', check: ok },
      { name: 'redis', check: fail },
    ]).readiness();

    expect(report.ready).toBe(false);
    expect(report.checks).toMatchObject({ postgres: { status: 'up' }, redis: { status: 'down' } });
  });

  it('treats a hanging dependency as down after the timeout', async () => {
    const startedAt = Date.now();
    const report = await new HealthService([{ name: 'postgres', check: hang }], { timeoutMs: 50 }).readiness();

    expect(report.ready).toBe(false);
    expect(report.checks.postgres?.status).toBe('down');
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it('does not leak internal error details in the report', async () => {
    const report = await new HealthService([{ name: 'postgres', check: fail }]).readiness();
    expect(JSON.stringify(report)).not.toContain('10.0.0.5');
  });
});
