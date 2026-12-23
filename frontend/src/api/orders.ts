import { apiRequest } from './client';
import { toQueryString } from './catalog';
import type { OrderDetail, OrderStatus, OrderSummary, Page, Payment } from './types';

export interface CheckoutResult {
  order: OrderDetail;
  payment: Payment;
}

/**
 * Sends only the address id. The server reads the cart and prices everything itself. The
 * Idempotency-Key makes a retry or double click create exactly one order.
 */
export function placeOrder(addressId: string, idempotencyKey: string): Promise<CheckoutResult> {
  return apiRequest<CheckoutResult>('/checkout', { method: 'POST', body: { addressId }, auth: true, headers: { 'Idempotency-Key': idempotencyKey } });
}

export const listOrders = (query: { page?: number; status?: OrderStatus } = {}, signal?: AbortSignal): Promise<Page<OrderSummary>> =>
  apiRequest<Page<OrderSummary>>(`/orders${toQueryString({ pageSize: 10, ...query })}`, { auth: true, ...(signal ? { signal } : {}) });

export const getOrder = (id: string, signal?: AbortSignal): Promise<OrderDetail> =>
  apiRequest<OrderDetail>(`/orders/${id}`, { auth: true, ...(signal ? { signal } : {}) });

export const cancelOrder = (id: string, reason?: string): Promise<OrderDetail> =>
  apiRequest<OrderDetail>(`/orders/${id}/cancel`, { method: 'POST', body: reason ? { reason } : {}, auth: true });

export const requestReturn = (id: string, reason: string): Promise<OrderDetail> =>
  apiRequest<OrderDetail>(`/orders/${id}/return`, { method: 'POST', body: { reason }, auth: true });

/** The simulated payment page: the simulated provider then calls our signed webhook. */
export const simulatePayment = (paymentId: string, outcome: 'succeeded' | 'failed'): Promise<Payment> =>
  apiRequest<Payment>(`/payment-sim/payments/${paymentId}/simulate`, { method: 'POST', body: { outcome }, auth: true });
