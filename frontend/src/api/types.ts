/** Mirrors the backend OpenAPI contract (http://localhost:<port>/docs). */

export type Role = 'customer' | 'admin';

export interface User {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  createdAt: string;
}

export interface AuthResponse {
  user: User;
  accessToken: string;
  tokenType: 'Bearer';
  /** Access token lifetime in seconds. */
  expiresIn: number;
}

export interface Address {
  id: string;
  fullName: string;
  phone: string;
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  isDefault: boolean;
  createdAt: string;
}

export type AddressInput = Omit<Address, 'id' | 'createdAt' | 'isDefault' | 'line2'> & {
  line2: string | null;
  isDefault?: boolean;
};

export interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface Category {
  id: string;
  name: string;
  slug: string;
  parentId: string | null;
}

export interface Product {
  id: string;
  sku: string;
  slug: string;
  name: string;
  description: string;
  /** Integer paise. */
  pricePaise: number;
  currency: 'INR';
  imageUrl: string | null;
  isActive: boolean;
  category: { id: string; name: string; slug: string };
  createdAt: string;
  available: number;
  inStock: boolean;
}

export interface CartLine {
  productId: string;
  sku: string;
  slug: string;
  name: string;
  imageUrl: string | null;
  unitPricePaise: number;
  quantity: number;
  lineTotalPaise: number;
  available: number;
  status: 'ok' | 'insufficient_stock' | 'out_of_stock' | 'unavailable';
}

export interface Cart {
  items: CartLine[];
  itemCount: number;
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  coupon: { code: string; discountPaise: number; error: string | null } | null;
  canCheckout: boolean;
  /** Only present when the server just created a guest cart. */
  guestToken?: string;
}

export interface WishlistItem {
  productId: string;
  slug: string;
  name: string;
  imageUrl: string | null;
  pricePaise: number;
  inStock: boolean;
  addedAt: string;
}

export type OrderStatus =
  | 'placed' | 'payment_failed' | 'paid' | 'packed' | 'shipped' | 'delivered' | 'cancelled'
  | 'return_requested' | 'return_approved' | 'return_rejected' | 'returned' | 'refunded';

export interface OrderItem {
  productId: string;
  sku: string;
  name: string;
  /** Price at the time of purchase, in paise. */
  unitPricePaise: number;
  quantity: number;
  lineTotalPaise: number;
}

export interface Payment {
  id: string;
  orderId: string;
  amountPaise: number;
  currency: 'INR';
  status: 'pending' | 'succeeded' | 'failed' | 'cancelled' | 'refunded';
  refundedPaise: number;
  createdAt: string;
}

export interface OrderSummary {
  id: string;
  userId: string;
  status: OrderStatus;
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  currency: 'INR';
  couponCode: string | null;
  itemCount: number;
  items: OrderItem[];
  createdAt: string;
  canCancel: boolean;
  canReturn: boolean;
}

export interface OrderDetail extends OrderSummary {
  shippingAddress: Omit<Address, 'id' | 'createdAt' | 'isDefault'>;
  reservationExpiresAt: string | null;
  paidAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  history: { from: OrderStatus | null; to: OrderStatus; actor: 'customer' | 'admin' | 'system'; reason: string | null; at: string }[];
  payment: Payment | null;
  return: { status: 'requested' | 'approved' | 'rejected' | 'received' | 'refunded'; reason: string; adminNote: string | null; requestedAt: string; resolvedAt: string | null } | null;
}

export interface StockItem {
  productId: string;
  sku: string | null;
  name: string | null;
  onHand: number;
  reserved: number;
  available: number;
  lowStockThreshold: number;
  isLow: boolean;
}

export interface Coupon {
  id: string;
  code: string;
  description: string;
  discountType: 'percent' | 'fixed';
  discountValue: number;
  maxDiscountPaise: number | null;
  minOrderPaise: number;
  usageLimit: number | null;
  usedCount: number;
  perUserLimit: number | null;
  startsAt: string | null;
  expiresAt: string | null;
  isActive: boolean;
}

export interface AuditLog {
  id: string;
  actorId: string | null;
  actorRole: 'customer' | 'admin' | 'system';
  action: string;
  entityType: string;
  entityId: string;
  before: unknown;
  after: unknown;
  requestId: string | null;
  createdAt: string;
}

export interface OutboxItem {
  id: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'sent' | 'failed';
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
}