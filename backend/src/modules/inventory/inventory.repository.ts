import type { DbPool, Queryable } from '../../shared/db/pool.js';

/** Only file in this module that talks to PostgreSQL. Reads and writes the `inventory` schema only. */

export interface StockRow {
  productId: string;
  onHand: number;
  reserved: number;
  lowStockThreshold: number;
  updatedAt: Date;
}

export type ReservationStatus = 'active' | 'committed' | 'released' | 'expired' | 'restocked';

export interface ReservationRow {
  id: string;
  referenceId: string;
  productId: string;
  quantity: number;
  status: ReservationStatus;
  expiresAt: Date;
}

const STOCK_COLS = `product_id AS "productId", on_hand AS "onHand", reserved, low_stock_threshold AS "lowStockThreshold", updated_at AS "updatedAt"`;
const RES_COLS = `id, reference_id AS "referenceId", product_id AS "productId", quantity, status, expires_at AS "expiresAt"`;

export class InventoryRepository {
  constructor(private readonly db: DbPool) {}

  /** Pass `q` when inside a transaction: a query on the pool would need a second connection. */
  async getStock(productIds: readonly string[], q: Queryable = this.db): Promise<StockRow[]> {
    if (productIds.length === 0) return [];
    const { rows } = await q.query<StockRow>(`SELECT ${STOCK_COLS} FROM inventory.stock WHERE product_id = ANY($1::uuid[])`, [productIds]);
    return rows;
  }

  async lockStock(productId: string, q: Queryable): Promise<StockRow | null> {
    const { rows } = await q.query<StockRow>(`SELECT ${STOCK_COLS} FROM inventory.stock WHERE product_id = $1 FOR UPDATE`, [productId]);
    return rows[0] ?? null;
  }

  async listStock(opts: { lowStockOnly: boolean; limit: number; offset: number }): Promise<{ rows: StockRow[]; total: number }> {
    const filter = opts.lowStockOnly ? 'WHERE (on_hand - reserved) <= low_stock_threshold' : '';
    const [list, count] = await Promise.all([
      this.db.query<StockRow>(`SELECT ${STOCK_COLS} FROM inventory.stock ${filter} ORDER BY (on_hand - reserved) ASC, product_id LIMIT $1 OFFSET $2`, [opts.limit, opts.offset]),
      this.db.query<{ total: number }>(`SELECT count(*)::int AS total FROM inventory.stock ${filter}`),
    ]);
    return { rows: list.rows, total: count.rows[0]?.total ?? 0 };
  }

  async upsertStock(productId: string, onHand: number, q: Queryable = this.db): Promise<void> {
    await q.query(
      `INSERT INTO inventory.stock (product_id, on_hand) VALUES ($1, $2)
       ON CONFLICT (product_id) DO NOTHING`,
      [productId, onHand],
    );
  }

  async setOnHand(productId: string, onHand: number, q: Queryable): Promise<void> {
    await q.query('UPDATE inventory.stock SET on_hand = $2, updated_at = now() WHERE product_id = $1', [productId, onHand]);
  }

  /**
   * The oversell guard: one atomic conditional UPDATE. It succeeds only if enough unreserved
   * stock exists *at that instant*, so two concurrent buyers of the last unit cannot both win.
   */
  async tryReserve(productId: string, quantity: number, q: Queryable): Promise<boolean> {
    const { rowCount } = await q.query(
      `UPDATE inventory.stock SET reserved = reserved + $2, updated_at = now()
       WHERE product_id = $1 AND on_hand - reserved >= $2`,
      [productId, quantity],
    );
    return (rowCount ?? 0) > 0;
  }

  async unreserve(productId: string, quantity: number, q: Queryable): Promise<void> {
    await q.query('UPDATE inventory.stock SET reserved = reserved - $2, updated_at = now() WHERE product_id = $1', [productId, quantity]);
  }

  /** Reserved stock is sold: both counters drop. */
  async sellReserved(productId: string, quantity: number, q: Queryable): Promise<void> {
    await q.query(
      'UPDATE inventory.stock SET on_hand = on_hand - $2, reserved = reserved - $2, updated_at = now() WHERE product_id = $1',
      [productId, quantity],
    );
  }

  /** Sells directly from free stock (used when a reservation already lapsed but the buyer paid). */
  async trySellFree(productId: string, quantity: number, q: Queryable): Promise<boolean> {
    const { rowCount } = await q.query(
      'UPDATE inventory.stock SET on_hand = on_hand - $2, updated_at = now() WHERE product_id = $1 AND on_hand - reserved >= $2',
      [productId, quantity],
    );
    return (rowCount ?? 0) > 0;
  }

  async addOnHand(productId: string, quantity: number, q: Queryable): Promise<void> {
    await q.query('UPDATE inventory.stock SET on_hand = on_hand + $2, updated_at = now() WHERE product_id = $1', [productId, quantity]);
  }

  // --- reservations ------------------------------------------------------------

  async findReservations(referenceId: string, q: Queryable = this.db, lock = false): Promise<ReservationRow[]> {
    const { rows } = await q.query<ReservationRow>(
      `SELECT ${RES_COLS} FROM inventory.reservations WHERE reference_id = $1 ORDER BY product_id ${lock ? 'FOR UPDATE' : ''}`,
      [referenceId],
    );
    return rows;
  }

  async insertReservation(input: { referenceId: string; productId: string; quantity: number; expiresAt: Date }, q: Queryable): Promise<void> {
    await q.query(
      'INSERT INTO inventory.reservations (reference_id, product_id, quantity, expires_at) VALUES ($1, $2, $3, $4)',
      [input.referenceId, input.productId, input.quantity, input.expiresAt],
    );
  }

  async setReservationStatus(id: string, status: ReservationStatus, q: Queryable): Promise<void> {
    await q.query('UPDATE inventory.reservations SET status = $2, updated_at = now() WHERE id = $1', [id, status]);
  }

  /** Locks (skipping rows other workers hold) active reservations that are past `cutoff`. */
  async lockExpiredActive(cutoff: Date, limit: number, q: Queryable): Promise<ReservationRow[]> {
    const { rows } = await q.query<ReservationRow>(
      `SELECT ${RES_COLS} FROM inventory.reservations WHERE status = 'active' AND expires_at < $1
       ORDER BY expires_at LIMIT $2 FOR UPDATE SKIP LOCKED`,
      [cutoff, limit],
    );
    return rows;
  }
}
