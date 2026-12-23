import type { DbPool } from '../../shared/db/pool.js';
import { withTransaction } from '../../shared/db/transaction.js';
import { AppError } from '../../shared/http/errors.js';
import { buildPage, toLimitOffset, type Page, type PaginationQuery } from '../../shared/http/pagination.js';
import type { Logger } from '../../shared/logger.js';
import type { InventoryRepository, StockRow } from './inventory.repository.js';

export interface ReserveItem {
  productId: string;
  quantity: number;
}

export interface StockDto {
  productId: string;
  onHand: number;
  reserved: number;
  available: number;
  lowStockThreshold: number;
  isLow: boolean;
}

export type CommitResult = 'committed' | 'out_of_stock' | 'not_found';

export interface InventoryPublicApi {
  /** Units that can be bought now, per product. Unknown products count as 0. */
  getAvailability(productIds: readonly string[]): Promise<Map<string, number>>;
  /**
   * Holds stock for `referenceId` (the order id) until `expiresAt`. All-or-nothing, and idempotent
   * per referenceId. Throws INSUFFICIENT_STOCK (409) naming the first product that is short.
   */
  reserve(referenceId: string, items: readonly ReserveItem[], expiresAt: Date): Promise<void>;
  /** Payment succeeded: the held stock is sold. Idempotent. */
  commit(referenceId: string): Promise<CommitResult>;
  /** Payment failed / order cancelled before paying: free the held stock. Idempotent. */
  release(referenceId: string): Promise<void>;
  /** Order cancelled or refunded after paying: put sold stock back. Idempotent. */
  restock(referenceId: string): Promise<void>;
}

const NOT_ENOUGH = Symbol('not-enough-stock');

export class InventoryService implements InventoryPublicApi {
  constructor(
    private readonly db: DbPool,
    private readonly repo: InventoryRepository,
    private readonly logger?: Logger,
  ) {}

  async getAvailability(productIds: readonly string[]): Promise<Map<string, number>> {
    const rows = await this.repo.getStock(productIds);
    return new Map(rows.map((r) => [r.productId, Math.max(0, r.onHand - r.reserved)]));
  }

  async reserve(referenceId: string, items: readonly ReserveItem[], expiresAt: Date): Promise<void> {
    const merged = new Map<string, number>();
    for (const item of items) {
      if (!Number.isInteger(item.quantity) || item.quantity < 1) throw new AppError(422, 'INVALID_QUANTITY', 'Quantity must be a positive integer');
      merged.set(item.productId, (merged.get(item.productId) ?? 0) + item.quantity);
    }
    // Lock rows in a fixed order so two checkouts with overlapping carts cannot deadlock.
    const ordered = [...merged.entries()].sort(([a], [b]) => (a < b ? -1 : 1));

    await withTransaction(this.db, async (tx) => {
      if ((await this.repo.findReservations(referenceId, tx, true)).length > 0) return; // retry of the same reservation

      for (const [productId, quantity] of ordered) {
        if (!(await this.repo.tryReserve(productId, quantity, tx))) {
          const [stock] = await this.repo.getStock([productId], tx);
          throw new AppError(409, 'INSUFFICIENT_STOCK', 'Not enough stock for one of the items', {
            productId,
            requested: quantity,
            available: stock ? Math.max(0, stock.onHand - stock.reserved) : 0,
          });
        }
        await this.repo.insertReservation({ referenceId, productId, quantity, expiresAt }, tx);
      }
    });
  }

  async commit(referenceId: string): Promise<CommitResult> {
    try {
      return await withTransaction(this.db, async (tx) => {
        const reservations = await this.repo.findReservations(referenceId, tx, true);
        if (reservations.length === 0) return 'not_found' as const;

        for (const r of reservations) {
          if (r.status === 'active') {
            await this.repo.sellReserved(r.productId, r.quantity, tx);
            await this.repo.setReservationStatus(r.id, 'committed', tx);
          } else if (r.status === 'released' || r.status === 'expired') {
            // The hold lapsed before the payment arrived. Sell from free stock if any is left.
            if (!(await this.repo.trySellFree(r.productId, r.quantity, tx))) throw NOT_ENOUGH;
            await this.repo.setReservationStatus(r.id, 'committed', tx);
          }
          // committed / restocked: nothing to do (idempotent)
        }
        return 'committed' as const;
      });
    } catch (err) {
      if (err === NOT_ENOUGH) return 'out_of_stock';
      throw err;
    }
  }

  async release(referenceId: string): Promise<void> {
    await this.releaseAs(referenceId, 'released');
  }

  async restock(referenceId: string): Promise<void> {
    await withTransaction(this.db, async (tx) => {
      for (const r of await this.repo.findReservations(referenceId, tx, true)) {
        if (r.status !== 'committed') continue;
        await this.repo.addOnHand(r.productId, r.quantity, tx);
        await this.repo.setReservationStatus(r.id, 'restocked', tx);
      }
    });
  }

  /**
   * Releases holds that nobody paid for. `graceSeconds` keeps a hold alive a little past its
   * expiry, so a payment that lands right at the deadline still finds its stock.
   * Returns how many reservations were released.
   */
  async expireDue(graceSeconds = 60, now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - graceSeconds * 1000);
    let total = 0;
    for (;;) {
      const batch = await withTransaction(this.db, async (tx) => {
        const due = await this.repo.lockExpiredActive(cutoff, 100, tx);
        for (const r of due) {
          await this.repo.unreserve(r.productId, r.quantity, tx);
          await this.repo.setReservationStatus(r.id, 'expired', tx);
        }
        return due.length;
      });
      total += batch;
      if (batch < 100) break;
    }
    if (total > 0) this.logger?.info({ released: total }, 'expired stock reservations released');
    return total;
  }

  // --- admin ---------------------------------------------------------------------

  async initStock(productId: string, onHand: number): Promise<void> {
    await this.repo.upsertStock(productId, onHand);
  }

  /** Changes on-hand stock by `delta`. Returns before/after for the audit trail. */
  async adjustStock(productId: string, delta: number): Promise<{ before: StockDto; after: StockDto }> {
    return withTransaction(this.db, async (tx) => {
      const before = await this.repo.lockStock(productId, tx);
      if (!before) throw new AppError(404, 'STOCK_NOT_FOUND', 'No stock record for this product');
      const next = before.onHand + delta;
      if (next < 0) throw new AppError(422, 'STOCK_NEGATIVE', 'Stock cannot go below zero');
      if (next < before.reserved) {
        throw new AppError(422, 'STOCK_BELOW_RESERVED', `${before.reserved} units are reserved by open orders`, { reserved: before.reserved });
      }
      await this.repo.setOnHand(productId, next, tx);
      return { before: toDto(before), after: toDto({ ...before, onHand: next }) };
    });
  }

  async listStock(query: PaginationQuery, lowStockOnly: boolean): Promise<Page<StockDto>> {
    const { limit, offset } = toLimitOffset(query);
    const { rows, total } = await this.repo.listStock({ lowStockOnly, limit, offset });
    return buildPage(rows.map(toDto), total, query);
  }

  async getStockFor(productId: string): Promise<StockDto | null> {
    const [row] = await this.repo.getStock([productId]);
    return row ? toDto(row) : null;
  }

  private async releaseAs(referenceId: string, status: 'released' | 'expired'): Promise<void> {
    await withTransaction(this.db, async (tx) => {
      for (const r of await this.repo.findReservations(referenceId, tx, true)) {
        if (r.status !== 'active') continue;
        await this.repo.unreserve(r.productId, r.quantity, tx);
        await this.repo.setReservationStatus(r.id, status, tx);
      }
    });
  }
}

function toDto(row: StockRow): StockDto {
  const available = Math.max(0, row.onHand - row.reserved);
  return {
    productId: row.productId,
    onHand: row.onHand,
    reserved: row.reserved,
    available,
    lowStockThreshold: row.lowStockThreshold,
    isLow: available <= row.lowStockThreshold,
  };
}
