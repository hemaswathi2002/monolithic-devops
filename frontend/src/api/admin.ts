import { apiRequest } from './client';
import { toQueryString } from './catalog';
import type { AuditLog, Coupon, OrderDetail, OrderStatus, OrderSummary, OutboxItem, Page, Product, StockItem } from './types';

const get = <T>(path: string, signal?: AbortSignal) => apiRequest<T>(`/admin${path}`, { auth: true, ...(signal ? { signal } : {}) });
const send = <T>(method: 'POST' | 'PATCH', path: string, body: unknown) => apiRequest<T>(`/admin${path}`, { method, body, auth: true });

// products
export const adminProducts = (q: { q?: string; page?: number }, signal?: AbortSignal) => get<Page<Product>>(`/products${toQueryString({ pageSize: 15, ...q })}`, signal);
export const createProduct = (body: { sku: string; name: string; description: string; categoryId: string; pricePaise: number; initialStock: number }) => send<Product>('POST', '/products', body);
export const updateProduct = (id: string, body: { pricePaise?: number; isActive?: boolean; name?: string; description?: string }) => send<Product>('PATCH', `/products/${id}`, body);

// inventory
export const adminStock = (q: { page?: number; lowStock?: boolean }, signal?: AbortSignal) => get<Page<StockItem>>(`/inventory${toQueryString({ pageSize: 15, page: q.page, lowStock: q.lowStock ? 'true' : undefined })}`, signal);
export const adjustStock = (productId: string, delta: number, reason: string) => send<StockItem>('PATCH', `/inventory/${productId}`, { delta, reason });

// coupons
export const adminCoupons = (q: { page?: number }, signal?: AbortSignal) => get<Page<Coupon>>(`/coupons${toQueryString({ pageSize: 15, ...q })}`, signal);
export const createCoupon = (body: Record<string, unknown>) => send<Coupon>('POST', '/coupons', body);
export const updateCoupon = (id: string, body: { isActive?: boolean }) => send<Coupon>('PATCH', `/coupons/${id}`, body);

// orders
export const adminOrders = (q: { page?: number; status?: OrderStatus }, signal?: AbortSignal) => get<Page<OrderSummary>>(`/orders${toQueryString({ pageSize: 15, ...q })}`, signal);
export const adminOrder = (id: string, signal?: AbortSignal) => get<OrderDetail>(`/orders/${id}`, signal);
export const changeOrderStatus = (id: string, to: string, reason?: string) => send<OrderDetail>('POST', `/orders/${id}/status`, { to, ...(reason ? { reason } : {}) });

// audit and outbox
export const auditLogs = (q: { page?: number; entityType?: string; action?: string; entityId?: string }, signal?: AbortSignal) => get<Page<AuditLog>>(`/audit-logs${toQueryString({ pageSize: 20, ...q })}`, signal);
export const outbox = (q: { page?: number; status?: string }, signal?: AbortSignal) => get<Page<OutboxItem>>(`/outbox${toQueryString({ pageSize: 20, ...q })}`, signal);
export const retryOutbox = (id: string) => apiRequest<void>(`/admin/outbox/${id}/retry`, { method: 'POST', auth: true });
