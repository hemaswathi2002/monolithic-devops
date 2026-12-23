import type { DbPool, Queryable } from '../../shared/db/pool.js';
import type { CouponRules } from './coupon.logic.js';

/** Only file in this module that talks to PostgreSQL. Reads and writes the `cart` schema only. */

export interface CartRow {
  id: string;
  userId: string | null;
  couponCode: string | null;
}
export interface CartItemRow {
  productId: string;
  quantity: number;
  addedAt: Date;
}
export interface WishlistRow {
  productId: string;
  createdAt: Date;
}
export interface CouponRow extends CouponRules {
  id: string;
  description: string;
  createdAt: Date;
}
export interface RedemptionRow {
  id: string;
  couponId: string;
  userId: string;
  orderId: string;
  discountPaise: number;
  status: 'reserved' | 'confirmed' | 'released';
}

const COUPON_COLS = `id, code, description, discount_type AS "discountType", discount_value AS "discountValue",
  max_discount_paise AS "maxDiscountPaise", min_order_paise AS "minOrderPaise", usage_limit AS "usageLimit",
  used_count AS "usedCount", per_user_limit AS "perUserLimit", starts_at AS "startsAt", expires_at AS "expiresAt",
  is_active AS "isActive", created_at AS "createdAt"`;
const REDEMPTION_COLS = `id, coupon_id AS "couponId", user_id AS "userId", order_id AS "orderId", discount_paise AS "discountPaise", status`;

export class CartRepository {
  constructor(private readonly db: DbPool) {}

  // --- carts -------------------------------------------------------------------

  async findCartByUser(userId: string, q: Queryable = this.db): Promise<CartRow | null> {
    const { rows } = await q.query<CartRow>('SELECT id, user_id AS "userId", coupon_code AS "couponCode" FROM cart.carts WHERE user_id = $1', [userId]);
    return rows[0] ?? null;
  }

  async findCartByGuestHash(hash: string, q: Queryable = this.db): Promise<CartRow | null> {
    const { rows } = await q.query<CartRow>(
      'SELECT id, user_id AS "userId", coupon_code AS "couponCode" FROM cart.carts WHERE guest_token_hash = $1 AND (expires_at IS NULL OR expires_at > now())',
      [hash],
    );
    return rows[0] ?? null;
  }

  /** Race-safe get-or-create for a user's single cart. */
  async getOrCreateUserCart(userId: string, q: Queryable = this.db): Promise<CartRow> {
    const { rows } = await q.query<CartRow>(
      `INSERT INTO cart.carts (user_id) VALUES ($1)
       ON CONFLICT (user_id) WHERE user_id IS NOT NULL DO UPDATE SET updated_at = now()
       RETURNING id, user_id AS "userId", coupon_code AS "couponCode"`,
      [userId],
    );
    return rows[0] as CartRow;
  }

  async createGuestCart(hash: string, expiresAt: Date, q: Queryable = this.db): Promise<CartRow> {
    const { rows } = await q.query<CartRow>(
      `INSERT INTO cart.carts (guest_token_hash, expires_at) VALUES ($1, $2)
       RETURNING id, user_id AS "userId", coupon_code AS "couponCode"`,
      [hash, expiresAt],
    );
    return rows[0] as CartRow;
  }

  async touchCart(cartId: string, guestExpiresAt: Date | null, q: Queryable = this.db): Promise<void> {
    await q.query('UPDATE cart.carts SET updated_at = now(), expires_at = COALESCE($2, expires_at) WHERE id = $1', [cartId, guestExpiresAt]);
  }

  async setCouponCode(cartId: string, code: string | null, q: Queryable = this.db): Promise<void> {
    await q.query('UPDATE cart.carts SET coupon_code = $2, updated_at = now() WHERE id = $1', [cartId, code]);
  }

  async deleteCart(cartId: string, q: Queryable): Promise<void> {
    await q.query('DELETE FROM cart.carts WHERE id = $1', [cartId]);
  }

  async deleteExpiredGuestCarts(now: Date): Promise<number> {
    const { rowCount } = await this.db.query('DELETE FROM cart.carts WHERE user_id IS NULL AND expires_at < $1', [now]);
    return rowCount ?? 0;
  }

  // --- items -------------------------------------------------------------------

  async listItems(cartId: string, q: Queryable = this.db): Promise<CartItemRow[]> {
    const { rows } = await q.query<CartItemRow>(
      'SELECT product_id AS "productId", quantity, added_at AS "addedAt" FROM cart.cart_items WHERE cart_id = $1 ORDER BY added_at, product_id',
      [cartId],
    );
    return rows;
  }

  async countItems(cartId: string, q: Queryable = this.db): Promise<number> {
    const { rows } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM cart.cart_items WHERE cart_id = $1', [cartId]);
    return rows[0]?.n ?? 0;
  }

  /** Adds to the existing quantity. The table CHECK (1..10) rejects going over the limit. */
  async addQuantity(cartId: string, productId: string, quantity: number, q: Queryable = this.db): Promise<void> {
    await q.query(
      `INSERT INTO cart.cart_items (cart_id, product_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (cart_id, product_id) DO UPDATE SET quantity = cart.cart_items.quantity + EXCLUDED.quantity, updated_at = now()`,
      [cartId, productId, quantity],
    );
  }

  /** Used when merging a guest cart: sums quantities but never exceeds the per-item limit of 10. */
  async mergeQuantity(cartId: string, productId: string, quantity: number, q: Queryable): Promise<void> {
    await q.query(
      `INSERT INTO cart.cart_items (cart_id, product_id, quantity) VALUES ($1, $2, LEAST($3, 10))
       ON CONFLICT (cart_id, product_id) DO UPDATE SET quantity = LEAST(10, cart.cart_items.quantity + EXCLUDED.quantity), updated_at = now()`,
      [cartId, productId, quantity],
    );
  }

  async setQuantity(cartId: string, productId: string, quantity: number, q: Queryable = this.db): Promise<boolean> {
    const { rowCount } = await q.query('UPDATE cart.cart_items SET quantity = $3, updated_at = now() WHERE cart_id = $1 AND product_id = $2', [cartId, productId, quantity]);
    return (rowCount ?? 0) > 0;
  }

  async deleteItem(cartId: string, productId: string, q: Queryable = this.db): Promise<boolean> {
    const { rowCount } = await q.query('DELETE FROM cart.cart_items WHERE cart_id = $1 AND product_id = $2', [cartId, productId]);
    return (rowCount ?? 0) > 0;
  }

  /** Removes `quantity` units of a product: lowers the count, or deletes the row when nothing is left. */
  async subtractQuantity(cartId: string, productId: string, quantity: number, q: Queryable): Promise<void> {
    // Delete first: if the decrement ran first, a partly-bought line (3 in cart, 2 bought -> 1) would then match
    // "quantity <= bought" and be deleted by mistake.
    await q.query('DELETE FROM cart.cart_items WHERE cart_id = $1 AND product_id = $2 AND quantity <= $3', [cartId, productId, quantity]);
    await q.query('UPDATE cart.cart_items SET quantity = quantity - $3, updated_at = now() WHERE cart_id = $1 AND product_id = $2 AND quantity > $3', [cartId, productId, quantity]);
  }

  // --- wishlist ----------------------------------------------------------------

  async addWishlist(userId: string, productId: string): Promise<void> {
    await this.db.query('INSERT INTO cart.wishlist_items (user_id, product_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [userId, productId]);
  }

  async removeWishlist(userId: string, productId: string): Promise<void> {
    await this.db.query('DELETE FROM cart.wishlist_items WHERE user_id = $1 AND product_id = $2', [userId, productId]);
  }

  async listWishlist(userId: string, limit: number, offset: number): Promise<{ rows: WishlistRow[]; total: number }> {
    const [list, count] = await Promise.all([
      this.db.query<WishlistRow>(
        'SELECT product_id AS "productId", created_at AS "createdAt" FROM cart.wishlist_items WHERE user_id = $1 ORDER BY created_at DESC, product_id LIMIT $2 OFFSET $3',
        [userId, limit, offset],
      ),
      this.db.query<{ n: number }>('SELECT count(*)::int AS n FROM cart.wishlist_items WHERE user_id = $1', [userId]),
    ]);
    return { rows: list.rows, total: count.rows[0]?.n ?? 0 };
  }

  // --- coupons -----------------------------------------------------------------

  async findCouponByCode(code: string, q: Queryable = this.db): Promise<CouponRow | null> {
    const { rows } = await q.query<CouponRow>(`SELECT ${COUPON_COLS} FROM cart.coupons WHERE code = $1`, [code]);
    return rows[0] ?? null;
  }

  async findCouponById(id: string, q: Queryable = this.db): Promise<CouponRow | null> {
    const { rows } = await q.query<CouponRow>(`SELECT ${COUPON_COLS} FROM cart.coupons WHERE id = $1`, [id]);
    return rows[0] ?? null;
  }

  /** Row lock: serialises every redemption of one coupon, which is what makes the limits race-safe. */
  async lockCouponByCode(code: string, q: Queryable): Promise<CouponRow | null> {
    const { rows } = await q.query<CouponRow>(`SELECT ${COUPON_COLS} FROM cart.coupons WHERE code = $1 FOR UPDATE`, [code]);
    return rows[0] ?? null;
  }

  async lockCouponById(id: string, q: Queryable): Promise<CouponRow | null> {
    const { rows } = await q.query<CouponRow>(`SELECT ${COUPON_COLS} FROM cart.coupons WHERE id = $1 FOR UPDATE`, [id]);
    return rows[0] ?? null;
  }

  async countUserUses(couponId: string, userId: string, q: Queryable = this.db): Promise<number> {
    const { rows } = await q.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM cart.coupon_redemptions WHERE coupon_id = $1 AND user_id = $2 AND status <> 'released'",
      [couponId, userId],
    );
    return rows[0]?.n ?? 0;
  }

  async findRedemptionByOrder(orderId: string, q: Queryable, lock = false): Promise<RedemptionRow | null> {
    const { rows } = await q.query<RedemptionRow>(`SELECT ${REDEMPTION_COLS} FROM cart.coupon_redemptions WHERE order_id = $1 ${lock ? 'FOR UPDATE' : ''}`, [orderId]);
    return rows[0] ?? null;
  }

  async insertRedemption(input: { couponId: string; userId: string; orderId: string; discountPaise: number }, q: Queryable): Promise<void> {
    await q.query('INSERT INTO cart.coupon_redemptions (coupon_id, user_id, order_id, discount_paise) VALUES ($1, $2, $3, $4)', [
      input.couponId,
      input.userId,
      input.orderId,
      input.discountPaise,
    ]);
  }

  async setRedemptionStatus(id: string, status: RedemptionRow['status'], q: Queryable): Promise<void> {
    await q.query('UPDATE cart.coupon_redemptions SET status = $2, updated_at = now() WHERE id = $1', [id, status]);
  }

  async addUsed(couponId: string, delta: 1 | -1, q: Queryable): Promise<void> {
    await q.query('UPDATE cart.coupons SET used_count = used_count + $2, updated_at = now() WHERE id = $1', [couponId, delta]);
  }

  async insertCoupon(c: Omit<CouponRow, 'id' | 'usedCount' | 'createdAt'>): Promise<CouponRow> {
    const { rows } = await this.db.query<CouponRow>(
      `INSERT INTO cart.coupons (code, description, discount_type, discount_value, max_discount_paise, min_order_paise,
         usage_limit, per_user_limit, starts_at, expires_at, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING ${COUPON_COLS}`,
      [c.code, c.description, c.discountType, c.discountValue, c.maxDiscountPaise, c.minOrderPaise, c.usageLimit, c.perUserLimit, c.startsAt, c.expiresAt, c.isActive],
    );
    return rows[0] as CouponRow;
  }

  async patchCoupon(
    id: string,
    p: {
      description?: string | undefined;
      isActive?: boolean | undefined;
      expiresAt?: Date | null | undefined;
      usageLimit?: number | null | undefined;
      perUserLimit?: number | null | undefined;
      minOrderPaise?: number | undefined;
    },
    q: Queryable,
  ): Promise<void> {
    await q.query(
      `UPDATE cart.coupons SET
         description = COALESCE($2, description),
         is_active = COALESCE($3, is_active),
         expires_at = CASE WHEN $4::boolean THEN $5::timestamptz ELSE expires_at END,
         usage_limit = CASE WHEN $6::boolean THEN $7::int ELSE usage_limit END,
         per_user_limit = CASE WHEN $8::boolean THEN $9::int ELSE per_user_limit END,
         min_order_paise = COALESCE($10, min_order_paise),
         updated_at = now()
       WHERE id = $1`,
      [id, p.description ?? null, p.isActive ?? null, p.expiresAt !== undefined, p.expiresAt ?? null, p.usageLimit !== undefined, p.usageLimit ?? null, p.perUserLimit !== undefined, p.perUserLimit ?? null, p.minOrderPaise ?? null],
    );
  }

  async listCoupons(limit: number, offset: number): Promise<{ rows: CouponRow[]; total: number }> {
    const [list, count] = await Promise.all([
      this.db.query<CouponRow>(`SELECT ${COUPON_COLS} FROM cart.coupons ORDER BY created_at DESC, id LIMIT $1 OFFSET $2`, [limit, offset]),
      this.db.query<{ n: number }>('SELECT count(*)::int AS n FROM cart.coupons'),
    ]);
    return { rows: list.rows, total: count.rows[0]?.n ?? 0 };
  }
}
