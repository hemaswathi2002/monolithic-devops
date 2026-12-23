import type { OrderStatus, Payment } from '../api/types';

const LABELS: Record<OrderStatus, string> = {
  placed: 'Awaiting payment',
  payment_failed: 'Payment failed',
  paid: 'Paid',
  packed: 'Packed',
  shipped: 'Shipped',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  return_requested: 'Return requested',
  return_approved: 'Return approved',
  return_rejected: 'Return rejected',
  returned: 'Returned',
  refunded: 'Refunded',
};

const TONE: Record<OrderStatus, 'info' | 'ok' | 'warn' | 'bad'> = {
  placed: 'warn',
  payment_failed: 'bad',
  paid: 'ok',
  packed: 'ok',
  shipped: 'info',
  delivered: 'ok',
  cancelled: 'bad',
  return_requested: 'warn',
  return_approved: 'info',
  return_rejected: 'bad',
  returned: 'info',
  refunded: 'info',
};

export const statusLabel = (status: OrderStatus): string => LABELS[status];

export function StatusBadge({ status }: { status: OrderStatus }) {
  return <span className={`pill ${TONE[status]}`}>{LABELS[status]}</span>;
}

const PAYMENT_TONE: Record<Payment['status'], 'info' | 'ok' | 'warn' | 'bad'> = { pending: 'warn', succeeded: 'ok', failed: 'bad', cancelled: 'bad', refunded: 'info' };

export function PaymentBadge({ status }: { status: Payment['status'] }) {
  return <span className={`pill ${PAYMENT_TONE[status]}`}>{status}</span>;
}
