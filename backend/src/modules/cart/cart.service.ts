import { createHash, randomBytes } from 'node:crypto';
import type { CatalogPublicApi, ProductSnapshot } from '../catalog/index.js';
import type { InventoryPublicApi } from '../inventory/index.js';
import type { DbPool } from '../../shared/db/pool.js';
import { withTransaction } from '../../shared/db/transaction.js';
import { AppError } from '../../shared/http/errors.js';
import { buildPage, toLimitOffset, type Page, type PaginationQuery } from '../../shared/http/pagination.js';
import type { CartRepository, CartRow } from './cart.repository.js';
import { MAX_DISTINCT_ITEMS, MAX_QUANTITY_PER_ITEM, type CartLine, type CartView, type WishlistItem } from './cart.schemas.js';
import { normalizeCode, type CouponService } from './coupon.service.js';

/** Who owns the cart: a signed-in user, or an anonymous visitor identified by a secret token. */
export type CartOwner = { userId: string } | { guestToken: string | null };

export interface PurchasedItem {
  productId: string;
  quantity: number;
}

/** What the order module uses at checkout. */
export interface CartPublicApi {
  /** Product ids, quantities and the applied coupon code. No prices: the order module prices them from the catalog. */
  getCheckoutSnapshot(userId: string): Promise<{ items: PurchasedItem[]; couponCode: string | null }>;
  /**
   * Payment succeeded: removes only what was bought. Items added after checkout started stay,
   * and a partially bought quantity is reduced, not deleted.
   */
  removePurchased(userId: string, items: readonly PurchasedItem[]): Promise<void>;
}

const GUEST_CART_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const isCheckViolation = (err: unknown) => (err as { code?: string }).code === '23514';

export interface CartServiceDeps {
  db: DbPool;
  repo: CartRepository;
  coupons: CouponService;
  catalog: CatalogPublicApi;
  inventory: InventoryPublicApi;
}

export class CartService implements CartPublicApi {
  constructor(private readonly deps: CartServiceDeps) {}

  // --- cart ----------------------------------------------------------------------

  async getCart(owner: CartOwner): Promise<CartView> {
    return this.buildView(await this.findCart(owner), userIdOf(owner));
  }

  async addItem(owner: CartOwner, productId: string, quantity: number): Promise<CartView> {
    const [product] = await this.deps.catalog.getProductsByIds([productId]);
    if (!product?.isActive) throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Product not found');

    const { cart, newGuestToken } = await this.ensureCart(owner);
    const existing = await this.deps.repo.listItems(cart.id);
    if (!existing.some((i) => i.productId === productId) && existing.length >= MAX_DISTINCT_ITEMS) {
      throw new AppError(422, 'CART_FULL', `A cart can hold at most ${MAX_DISTINCT_ITEMS} different products`);
    }
    try {
      await this.deps.repo.addQuantity(cart.id, productId, quantity);
    } catch (err) {
      if (isCheckViolation(err)) throw new AppError(422, 'QUANTITY_LIMIT', `You can buy at most ${MAX_QUANTITY_PER_ITEM} of one item per order`);
      throw err;
    }
    await this.touch(cart);
    return this.withGuestToken(await this.buildView(cart, userIdOf(owner)), newGuestToken);
  }

  async setQuantity(owner: CartOwner, productId: string, quantity: number): Promise<CartView> {
    const cart = await this.findCart(owner);
    if (!cart || !(await this.deps.repo.setQuantity(cart.id, productId, quantity))) {
      throw new AppError(404, 'CART_ITEM_NOT_FOUND', 'Item is not in your cart');
    }
    await this.touch(cart);
    return this.buildView(cart, userIdOf(owner));
  }

  async removeItem(owner: CartOwner, productId: string): Promise<CartView> {
    const cart = await this.findCart(owner);
    if (!cart) return this.buildView(null, userIdOf(owner));

    await this.deps.repo.deleteItem(cart.id, productId);
    let current = cart;
    if (cart.couponCode && (await this.deps.repo.countItems(cart.id)) === 0) {
      await this.deps.repo.setCouponCode(cart.id, null); // a coupon cannot outlive an empty cart
      current = { ...cart, couponCode: null };
    }
    await this.touch(cart);
    return this.buildView(current, userIdOf(owner));
  }

  async applyCoupon(owner: CartOwner, rawCode: string): Promise<CartView> {
    const cart = await this.findCart(owner);
    const items = cart ? await this.deps.repo.listItems(cart.id) : [];
    if (!cart || items.length === 0) throw new AppError(422, 'CART_EMPTY', 'Add items to your cart before applying a coupon');

    const subtotal = (await this.priceLines(items)).subtotalPaise;
    const code = normalizeCode(rawCode);
    await this.deps.coupons.evaluate(code, userIdOf(owner), subtotal); // throws COUPON_INVALID with the reason
    await this.deps.repo.setCouponCode(cart.id, code);
    return this.buildView({ ...cart, couponCode: code }, userIdOf(owner));
  }

  async removeCoupon(owner: CartOwner): Promise<CartView> {
    const cart = await this.findCart(owner);
    if (cart) await this.deps.repo.setCouponCode(cart.id, null);
    return this.buildView(cart ? { ...cart, couponCode: null } : null, userIdOf(owner));
  }

  /** After login: folds the guest cart into the user's cart (quantities add up, capped), then deletes it. */
  async mergeGuestCart(userId: string, guestToken: string): Promise<CartView> {
    await withTransaction(this.deps.db, async (tx) => {
      const guest = await this.deps.repo.findCartByGuestHash(hashToken(guestToken), tx);
      if (!guest) return;
      const mine = await this.deps.repo.getOrCreateUserCart(userId, tx);
      for (const item of await this.deps.repo.listItems(guest.id, tx)) {
        await this.deps.repo.mergeQuantity(mine.id, item.productId, item.quantity, tx);
      }
      if (!mine.couponCode && guest.couponCode) await this.deps.repo.setCouponCode(mine.id, guest.couponCode, tx);
      await this.deps.repo.deleteCart(guest.id, tx);
    });
    return this.getCart({ userId });
  }

  // --- public API for the order module --------------------------------------------

  async getCheckoutSnapshot(userId: string): Promise<{ items: PurchasedItem[]; couponCode: string | null }> {
    const cart = await this.deps.repo.findCartByUser(userId);
    if (!cart) return { items: [], couponCode: null };
    const items = await this.deps.repo.listItems(cart.id);
    return { items: items.map((i) => ({ productId: i.productId, quantity: i.quantity })), couponCode: cart.couponCode };
  }

  async removePurchased(userId: string, items: readonly PurchasedItem[]): Promise<void> {
    await withTransaction(this.deps.db, async (tx) => {
      const cart = await this.deps.repo.findCartByUser(userId, tx);
      if (!cart) return;
      for (const item of items) await this.deps.repo.subtractQuantity(cart.id, item.productId, item.quantity, tx);
      // The coupon belonged to the order that was just paid for. It does not carry over to what is left.
      await this.deps.repo.setCouponCode(cart.id, null, tx);
    });
  }

  async purgeExpiredGuestCarts(now: Date = new Date()): Promise<number> {
    return this.deps.repo.deleteExpiredGuestCarts(now);
  }

  // --- wishlist ------------------------------------------------------------------

  async addToWishlist(userId: string, productId: string): Promise<void> {
    const [product] = await this.deps.catalog.getProductsByIds([productId]);
    if (!product?.isActive) throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Product not found');
    await this.deps.repo.addWishlist(userId, productId);
  }

  async removeFromWishlist(userId: string, productId: string): Promise<void> {
    await this.deps.repo.removeWishlist(userId, productId);
  }

  async listWishlist(userId: string, query: PaginationQuery): Promise<Page<WishlistItem>> {
    const { limit, offset } = toLimitOffset(query);
    const { rows, total } = await this.deps.repo.listWishlist(userId, limit, offset);
    const ids = rows.map((r) => r.productId);
    const [products, availability] = await Promise.all([this.deps.catalog.getProductsByIds(ids), this.deps.inventory.getAvailability(ids)]);
    const byId = new Map(products.map((p) => [p.id, p]));

    const items: WishlistItem[] = [];
    for (const row of rows) {
      const p = byId.get(row.productId);
      if (!p?.isActive) continue; // products removed since being saved simply disappear from the list
      items.push({
        productId: p.id,
        slug: p.slug,
        name: p.name,
        imageUrl: p.imageUrl,
        pricePaise: p.pricePaise,
        inStock: (availability.get(p.id) ?? 0) > 0,
        addedAt: new Date(row.createdAt).toISOString(),
      });
    }
    return buildPage(items, total, query);
  }

  // --- internals -----------------------------------------------------------------

  private async findCart(owner: CartOwner): Promise<CartRow | null> {
    if ('userId' in owner) return this.deps.repo.findCartByUser(owner.userId);
    return owner.guestToken ? this.deps.repo.findCartByGuestHash(hashToken(owner.guestToken)) : null;
  }

  private async ensureCart(owner: CartOwner): Promise<{ cart: CartRow; newGuestToken?: string }> {
    if ('userId' in owner) return { cart: await this.deps.repo.getOrCreateUserCart(owner.userId) };
    const existing = await this.findCart(owner);
    if (existing) return { cart: existing };
    const token = randomBytes(32).toString('base64url');
    const cart = await this.deps.repo.createGuestCart(hashToken(token), new Date(Date.now() + GUEST_CART_TTL_MS));
    return { cart, newGuestToken: token };
  }

  private touch(cart: CartRow): Promise<void> {
    return this.deps.repo.touchCart(cart.id, cart.userId ? null : new Date(Date.now() + GUEST_CART_TTL_MS));
  }

  private withGuestToken(view: CartView, token: string | undefined): CartView {
    return token ? { ...view, guestToken: token } : view;
  }

  /** Prices lines from the live catalog. The client never supplies a price. */
  private async priceLines(items: readonly { productId: string; quantity: number }[]): Promise<{ lines: CartLine[]; subtotalPaise: number }> {
    const ids = items.map((i) => i.productId);
    const [products, availability] = await Promise.all([this.deps.catalog.getProductsByIds(ids), this.deps.inventory.getAvailability(ids)]);
    const byId = new Map<string, ProductSnapshot>(products.map((p) => [p.id, p]));

    let subtotalPaise = 0;
    const lines: CartLine[] = items.map((item) => {
      const product = byId.get(item.productId);
      const available = availability.get(item.productId) ?? 0;
      if (!product?.isActive) {
        return { productId: item.productId, sku: product?.sku ?? '', slug: product?.slug ?? '', name: product?.name ?? 'Unavailable product', imageUrl: null, unitPricePaise: 0, quantity: item.quantity, lineTotalPaise: 0, available: 0, status: 'unavailable' as const };
      }
      const lineTotalPaise = product.pricePaise * item.quantity;
      subtotalPaise += lineTotalPaise;
      const status = available <= 0 ? 'out_of_stock' : available < item.quantity ? 'insufficient_stock' : 'ok';
      return { productId: product.id, sku: product.sku, slug: product.slug, name: product.name, imageUrl: product.imageUrl, unitPricePaise: product.pricePaise, quantity: item.quantity, lineTotalPaise, available, status };
    });
    return { lines, subtotalPaise };
  }

  private async buildView(cart: CartRow | null, userId: string | null): Promise<CartView> {
    const items = cart ? await this.deps.repo.listItems(cart.id) : [];
    const { lines, subtotalPaise } = await this.priceLines(items);

    let coupon: CartView['coupon'] = null;
    let discountPaise = 0;
    if (cart?.couponCode && lines.length > 0) {
      try {
        const evaluation = await this.deps.coupons.evaluate(cart.couponCode, userId, subtotalPaise);
        discountPaise = evaluation.discountPaise;
        coupon = { code: cart.couponCode, discountPaise, error: null };
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        // A coupon can stop being valid after it was applied (expired, minimum no longer met). Show why; charge no discount.
        coupon = { code: cart.couponCode, discountPaise: 0, error: err.message };
      }
    }

    return {
      items: lines,
      itemCount: lines.reduce((sum, l) => sum + l.quantity, 0),
      subtotalPaise,
      discountPaise,
      totalPaise: subtotalPaise - discountPaise,
      coupon,
      canCheckout: lines.length > 0 && lines.every((l) => l.status === 'ok'),
    };
  }
}

function userIdOf(owner: CartOwner): string | null {
  return 'userId' in owner ? owner.userId : null;
}
