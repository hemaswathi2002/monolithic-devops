import { z } from 'zod';
import { PaginationQuerySchema } from '../../shared/http/pagination.js';
import { PaymentSchema } from '../payment-sim/index.js';
import { ADMIN_TARGET_STATUSES, ORDER_STATUSES } from './order.state.js';

const Status = z.enum(ORDER_STATUSES);

export const OrderItemSchema = z.object({
  productId: z.uuid(),
  sku: z.string(),
  name: z.string(),
  /** Price at the time of purchase, in paise. */
  unitPricePaise: z.int(),
  quantity: z.int(),
  lineTotalPaise: z.int(),
});

export const ShippingAddressSchema = z.object({
  fullName: z.string(),
  phone: z.string(),
  line1: z.string(),
  line2: z.string().nullable(),
  city: z.string(),
  state: z.string(),
  postalCode: z.string(),
  country: z.string(),
});

export const OrderSummarySchema = z
  .object({
    id: z.uuid(),
    userId: z.uuid(),
    status: Status,
    subtotalPaise: z.int(),
    discountPaise: z.int(),
    totalPaise: z.int(),
    currency: z.literal('INR'),
    couponCode: z.string().nullable(),
    itemCount: z.int(),
    items: z.array(OrderItemSchema),
    createdAt: z.string(),
    canCancel: z.boolean(),
    canReturn: z.boolean(),
  })
  .meta({ id: 'OrderSummary' });

export const ReturnSchema = z.object({
  status: z.enum(['requested', 'approved', 'rejected', 'received', 'refunded']),
  reason: z.string(),
  adminNote: z.string().nullable(),
  requestedAt: z.string(),
  resolvedAt: z.string().nullable(),
});

export const OrderDetailSchema = OrderSummarySchema.extend({
  shippingAddress: ShippingAddressSchema,
  reservationExpiresAt: z.string().nullable(),
  paidAt: z.string().nullable(),
  deliveredAt: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  history: z.array(
    z.object({
      from: Status.nullable(),
      to: Status,
      actor: z.enum(['customer', 'admin', 'system']),
      reason: z.string().nullable(),
      at: z.string(),
    }),
  ),
  payment: PaymentSchema.nullable(),
  return: ReturnSchema.nullable(),
}).meta({ id: 'OrderDetail' });

export const CheckoutBodySchema = z.object({ addressId: z.uuid() });
export const IdempotencyHeaderSchema = z.object({
  'idempotency-key': z
    .string()
    .min(8, 'Idempotency-Key must be 8-128 characters')
    .max(128)
    .regex(/^[A-Za-z0-9._:-]+$/, 'Idempotency-Key may contain letters, numbers and . _ : -'),
});
export const CheckoutResponseSchema = z.object({ order: OrderDetailSchema, payment: PaymentSchema }).meta({ id: 'CheckoutResponse' });

export const OrderParamsSchema = z.object({ id: z.uuid() });
export const OrderListQuerySchema = PaginationQuerySchema.extend({ status: Status.optional() });
export const CancelBodySchema = z.object({ reason: z.string().trim().max(200).optional() });
export const ReturnBodySchema = z.object({ reason: z.string().trim().min(3).max(500) });

export const AdminOrderListQuerySchema = OrderListQuerySchema.extend({ userId: z.uuid().optional() });
export const AdminStatusBodySchema = z.object({
  to: z.enum(ADMIN_TARGET_STATUSES),
  /** Required when rejecting a return. */
  reason: z.string().trim().min(1).max(500).optional(),
  note: z.string().trim().max(500).optional(),
});

export type OrderSummary = z.infer<typeof OrderSummarySchema>;
export type OrderDetail = z.infer<typeof OrderDetailSchema>;
export type AdminStatusBody = z.infer<typeof AdminStatusBodySchema>;
export type OrderListQuery = z.infer<typeof OrderListQuerySchema>;
export type AdminOrderListQuery = z.infer<typeof AdminOrderListQuerySchema>;
