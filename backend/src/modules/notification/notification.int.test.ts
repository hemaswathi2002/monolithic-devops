import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, type TestContext } from '../../../test/helpers/app.js';
import { createLogger } from '../../shared/logger.js';
import { withTransaction } from '../../shared/db/transaction.js';
import { uuidv7 } from '../../shared/ids.js';
import { NotificationRepository } from './notification.repository.js';
import { MAX_ATTEMPTS, NotificationService, retryDelaySeconds, type Deliverer } from './notification.service.js';

let t: TestContext;
const event = (type = 'order.paid') => ({ aggregateType: 'order', aggregateId: uuidv7(), eventType: type, payload: { n: 1 } });

beforeAll(async () => {
  t = await createTestContext();
});
beforeEach(async () => {
  await t.reset();
});
afterAll(async () => {
  await t.close();
});

function service(deliver: Deliverer): NotificationService {
  return new NotificationService(t.db, new NotificationRepository(t.db), deliver, createLogger(t.env));
}
const rows = async () => (await t.db.query('SELECT event_type, status, attempts, last_error, next_attempt_at > now() AS in_future FROM notification.outbox ORDER BY created_at, id')).rows;

describe('retryDelaySeconds', () => {
  it('backs off exponentially and is capped at one hour', () => {
    expect([1, 2, 3, 4].map(retryDelaySeconds)).toEqual([10, 20, 40, 80]);
    expect(retryDelaySeconds(30)).toBe(3_600);
  });
});

describe('the transactional outbox (ADR-001)', () => {
  it('an event is saved WITH the caller\'s change when it commits...', async () => {
    const svc = service(async () => undefined);
    await withTransaction(t.db, async (tx) => {
      await tx.query("CREATE TEMP TABLE IF NOT EXISTS probe (n int)");
      await svc.enqueue(event(), { tx });
    });
    expect(await rows()).toHaveLength(1);
  });

  it('...and disappears with it when the caller\'s transaction rolls back (no phantom events)', async () => {
    const svc = service(async () => undefined);
    await expect(
      withTransaction(t.db, async (tx) => {
        await svc.enqueue(event('order.paid'), { tx });
        throw new Error('the order update failed after the event was queued');
      }),
    ).rejects.toThrow('order update failed');
    expect(await rows()).toHaveLength(0);
  });

  it('a failed order change leaves no event and no history (checkout inside one transaction)', async () => {
    // Stock change fails the DB CHECK constraint, in the same transaction as the enqueue.
    const svc = service(async () => undefined);
    await t.app.modules.inventory.service.initStock('0195a000-0000-7000-8000-0000000000d1', 1);
    await expect(
      withTransaction(t.db, async (tx) => {
        await svc.enqueue(event(), { tx });
        await tx.query('UPDATE inventory.stock SET reserved = 5 WHERE product_id = $1', ['0195a000-0000-7000-8000-0000000000d1']);
      }),
    ).rejects.toThrow(/stock_reserved_within_on_hand/);
    expect(await rows()).toHaveLength(0);
  });
});

describe('dispatching', () => {
  it('delivers pending events once and marks them sent', async () => {
    const delivered: string[] = [];
    const svc = service(async (e) => void delivered.push(e.eventType));
    await withTransaction(t.db, async (tx) => {
      await svc.enqueue(event('order.placed'), { tx });
      await svc.enqueue(event('order.paid'), { tx });
    });

    expect(await svc.dispatchDue()).toEqual({ sent: 2, failed: 0 });
    expect(delivered).toEqual(['order.placed', 'order.paid']); // in creation order
    expect((await rows()).map((r) => r.status)).toEqual(['sent', 'sent']);
    expect(await svc.dispatchDue()).toEqual({ sent: 0, failed: 0 });
    expect(delivered).toHaveLength(2);
  });

  it('a failing delivery is retried later with backoff, not immediately and not forever', async () => {
    let fail = true;
    const svc = service(async () => {
      if (fail) throw new Error('smtp unreachable');
    });
    await withTransaction(t.db, (tx) => svc.enqueue(event(), { tx }));

    expect(await svc.dispatchDue()).toEqual({ sent: 0, failed: 1 });
    expect((await rows())[0]).toMatchObject({ status: 'pending', attempts: 1, last_error: 'smtp unreachable', in_future: true });
    expect(await svc.dispatchDue()).toEqual({ sent: 0, failed: 0 }); // not due yet

    fail = false;
    await t.db.query('UPDATE notification.outbox SET next_attempt_at = now()');
    expect(await svc.dispatchDue()).toEqual({ sent: 1, failed: 0 });
    expect((await rows())[0]).toMatchObject({ status: 'sent', attempts: 2, last_error: null });
  });

  it(`gives up after ${MAX_ATTEMPTS} attempts (status failed), and an admin can requeue it`, async () => {
    const svc = service(async () => {
      throw new Error('permanent failure');
    });
    await withTransaction(t.db, (tx) => svc.enqueue(event(), { tx }));
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      await t.db.query('UPDATE notification.outbox SET next_attempt_at = now()');
      await svc.dispatchDue();
    }
    expect((await rows())[0]).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS });
    expect(await svc.dispatchDue()).toEqual({ sent: 0, failed: 0 });

    const id = (await t.db.query('SELECT id FROM notification.outbox')).rows[0].id as string;
    expect(await svc.retry(id)).toBe(true);
    expect(await svc.retry(id)).toBe(false);
    expect((await rows())[0]).toMatchObject({ status: 'pending', attempts: 0 });
  });

  it('SEVERAL DISPATCHERS AT ONCE deliver each event exactly once (SKIP LOCKED)', async () => {
    const counts = new Map<string, number>();
    const slow: Deliverer = async (e) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      counts.set(e.id, (counts.get(e.id) ?? 0) + 1);
    };
    const dispatchers = Array.from({ length: 4 }, () => service(slow));
    await withTransaction(t.db, async (tx) => {
      for (let i = 0; i < 12; i++) await dispatchers[0]?.enqueue(event(`order.e${i}`), { tx });
    });

    const results = await Promise.all(dispatchers.map((d) => d.dispatchDue(5)));
    expect(results.reduce((sum, r) => sum + r.sent, 0)).toBe(12);
    expect(counts.size).toBe(12);
    expect([...counts.values()].every((n) => n === 1)).toBe(true);
  });
});
