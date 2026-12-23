import { z } from 'zod';
import type { CatalogService, CreateCategoryBody, CreateProductBody, ProductDto, ProductListQuery, UpdateCategoryBody, UpdateProductBody } from '../catalog/index.js';
import type { CouponService, CreateCouponBody, UpdateCouponBody } from '../cart/index.js';
import type { InventoryService } from '../inventory/index.js';
import type { NotificationService } from '../notification/index.js';
import type { AdminStatusBody, OrderService } from '../order/index.js';
import { buildPage, type Page, type PaginationQuery } from '../../shared/http/pagination.js';
import type { AuditService } from './audit.service.js';

export const StockItemSchema = z
  .object({
    productId: z.uuid(),
    sku: z.string().nullable(),
    name: z.string().nullable(),
    onHand: z.int(),
    reserved: z.int(),
    available: z.int(),
    lowStockThreshold: z.int(),
    isLow: z.boolean(),
  })
  .meta({ id: 'StockItem' });
export type StockItem = z.infer<typeof StockItemSchema>;

export const AdjustStockBodySchema = z.object({
  /** Units to add (positive) or remove (negative). */
  delta: z.int().min(-1_000_000).max(1_000_000).refine((n) => n !== 0, 'delta must not be 0'),
  reason: z.string().trim().min(3, 'Give a reason').max(200),
});
export type AdjustStockBody = z.infer<typeof AdjustStockBodySchema>;

export interface AdminActor {
  id: string;
  requestId?: string | undefined;
}

export interface AdminServiceDeps {
  catalog: CatalogService;
  inventory: InventoryService;
  coupons: CouponService;
  orders: OrderService;
  notification: NotificationService;
  audit: AuditService;
}

/**
 * Admin operations. Each one calls the owning module's service and then records an audit entry
 * with before/after values, so every price, stock, coupon and order-status change is traceable.
 */
export class AdminService {
  constructor(private readonly deps: AdminServiceDeps) {}

  // --- catalog -----------------------------------------------------------------------

  listProducts(query: ProductListQuery): Promise<Page<ProductDto>> {
    return this.deps.catalog.listProducts(query, { includeInactive: true });
  }

  async createProduct(input: CreateProductBody, actor: AdminActor): Promise<ProductDto> {
    const created = await this.deps.catalog.createProduct(input);
    await this.deps.inventory.initStock(created.id, input.initialStock);
    await this.audit(actor, 'product.created', 'product', created.id, undefined, { sku: created.sku, name: created.name, pricePaise: created.pricePaise, initialStock: input.initialStock });
    return this.deps.catalog.getProductUncached(created.id);
  }

  async updateProduct(id: string, input: UpdateProductBody, actor: AdminActor): Promise<ProductDto> {
    const { before, after } = await this.deps.catalog.updateProduct(id, input);
    if (before.pricePaise !== after.pricePaise) {
      await this.audit(actor, 'product.price_changed', 'product', id, { pricePaise: before.pricePaise }, { pricePaise: after.pricePaise });
    }
    if (before.isActive !== after.isActive) {
      await this.audit(actor, after.isActive ? 'product.activated' : 'product.deactivated', 'product', id, { isActive: before.isActive }, { isActive: after.isActive });
    }
    const touched = before.name !== after.name || before.description !== after.description || before.category.id !== after.category.id || before.imageUrl !== after.imageUrl;
    if (touched) {
      await this.audit(actor, 'product.updated', 'product', id, { name: before.name, categoryId: before.category.id }, { name: after.name, categoryId: after.category.id });
    }
    return after;
  }

  async createCategory(input: CreateCategoryBody, actor: AdminActor) {
    const category = await this.deps.catalog.createCategory(input);
    await this.audit(actor, 'category.created', 'category', category.id, undefined, category);
    return category;
  }

  async updateCategory(id: string, input: UpdateCategoryBody, actor: AdminActor) {
    const { before, after } = await this.deps.catalog.updateCategory(id, input);
    await this.audit(actor, 'category.updated', 'category', id, before, after);
    return after;
  }

  // --- inventory ---------------------------------------------------------------------

  async listStock(query: PaginationQuery, lowStockOnly: boolean): Promise<Page<StockItem>> {
    const page = await this.deps.inventory.listStock(query, lowStockOnly);
    const products = new Map((await this.deps.catalog.getProductsByIds(page.items.map((s) => s.productId))).map((p) => [p.id, p]));
    return buildPage(
      page.items.map((s) => ({ ...s, sku: products.get(s.productId)?.sku ?? null, name: products.get(s.productId)?.name ?? null })),
      page.total,
      query,
    );
  }

  async adjustStock(productId: string, input: AdjustStockBody, actor: AdminActor): Promise<StockItem> {
    const { before, after } = await this.deps.inventory.adjustStock(productId, input.delta);
    await this.audit(actor, 'stock.adjusted', 'product', productId, { onHand: before.onHand }, { onHand: after.onHand, delta: input.delta, reason: input.reason });
    const [product] = await this.deps.catalog.getProductsByIds([productId]);
    return { ...after, sku: product?.sku ?? null, name: product?.name ?? null };
  }

  // --- coupons -----------------------------------------------------------------------

  listCoupons(query: PaginationQuery) {
    return this.deps.coupons.listCoupons(query);
  }

  async createCoupon(input: CreateCouponBody, actor: AdminActor) {
    const coupon = await this.deps.coupons.createCoupon(input);
    await this.audit(actor, 'coupon.created', 'coupon', coupon.id, undefined, coupon);
    return coupon;
  }

  async updateCoupon(id: string, input: UpdateCouponBody, actor: AdminActor) {
    const { before, after } = await this.deps.coupons.updateCoupon(id, input);
    await this.audit(actor, 'coupon.updated', 'coupon', id, before, after);
    return after;
  }

  // --- orders (the order module audits status changes itself) --------------------------

  listOrders(...args: Parameters<OrderService['listAll']>) {
    return this.deps.orders.listAll(...args);
  }

  getOrder(id: string) {
    return this.deps.orders.getOrderAdmin(id);
  }

  changeOrderStatus(id: string, input: AdminStatusBody, actor: AdminActor) {
    return this.deps.orders.adminChangeStatus(id, actor.id, input, { requestId: actor.requestId });
  }

  // --- notifications -----------------------------------------------------------------

  listOutbox(...args: Parameters<NotificationService['list']>) {
    return this.deps.notification.list(...args);
  }

  async retryOutbox(id: string, actor: AdminActor): Promise<boolean> {
    const requeued = await this.deps.notification.retry(id);
    if (requeued) await this.audit(actor, 'outbox.retried', 'outbox', id, { status: 'failed' }, { status: 'pending' });
    return requeued;
  }

  listAudit(...args: Parameters<AuditService['list']>) {
    return this.deps.audit.list(...args);
  }

  private audit(actor: AdminActor, action: string, entityType: string, entityId: string, before: unknown, after: unknown): Promise<void> {
    return this.deps.audit.record({ actorId: actor.id, actorRole: 'admin', action, entityType, entityId, before, after, requestId: actor.requestId });
  }
}
