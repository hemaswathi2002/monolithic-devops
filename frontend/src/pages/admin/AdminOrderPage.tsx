import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { adminOrder, changeOrderStatus } from '../../api/admin';
import type { OrderStatus } from '../../api/types';
import { PaymentBadge, StatusBadge, statusLabel } from '../../components/StatusBadge';
import { formatPaise } from '../../lib/money';
import { errorText, useLoad } from '../../lib/useLoad';

interface Action {
  to: string;
  label: string;
  needsReason?: boolean;
  danger?: boolean;
}

/**
 * Buttons offered per status. This only mirrors the server's state machine so admins see sensible
 * choices: the server is the authority and rejects anything else (409 INVALID_TRANSITION).
 * "Paid" is deliberately missing everywhere: only the signed payment webhook can mark an order paid.
 */
const ACTIONS: Partial<Record<OrderStatus, Action[]>> = {
  placed: [{ to: 'cancelled', label: 'Cancel order', danger: true }],
  paid: [{ to: 'packed', label: 'Mark as packed' }, { to: 'cancelled', label: 'Cancel and refund', danger: true }],
  packed: [{ to: 'shipped', label: 'Mark as shipped' }, { to: 'cancelled', label: 'Cancel and refund', danger: true }],
  shipped: [{ to: 'delivered', label: 'Mark as delivered' }],
  return_requested: [{ to: 'return_approved', label: 'Approve return' }, { to: 'return_rejected', label: 'Reject return', needsReason: true, danger: true }],
  return_approved: [{ to: 'returned', label: 'Mark return received' }],
  returned: [{ to: 'refunded', label: 'Refund and restock' }],
};

export function AdminOrderPage() {
  const { id = '' } = useParams();
  const { data: order, error, reload } = useLoad((signal) => adminOrder(id, signal), [id]);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reason, setReason] = useState('');

  async function run(action: Action) {
    if (action.needsReason && reason.trim().length === 0) return setActionError('Enter a reason first.');
    if (action.danger && !window.confirm(`${action.label}?`)) return;
    setBusy(true);
    setActionError(null);
    try {
      await changeOrderStatus(id, action.to, reason.trim() || undefined);
      setReason('');
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      reload();
      setBusy(false);
    }
  }

  if (error && !order) return <p className="form-error">{error}</p>;
  if (!order) return <p className="muted">Loading…</p>;
  const actions = ACTIONS[order.status] ?? [];

  return (
    <>
      <p className="small">
        <Link to="/admin/orders">Orders</Link> ›
      </p>
      <div className="order-head">
        <h2>Order {order.id.slice(-8).toUpperCase()}</h2>
        <StatusBadge status={order.status} />
        <span className="grow" />
        <strong>{formatPaise(order.totalPaise)}</strong>
      </div>
      <p className="muted small">
        Customer {order.userId} · placed {new Date(order.createdAt).toLocaleString()}
        {order.payment && (
          <>
            {' '}
            · payment <PaymentBadge status={order.payment.status} />
          </>
        )}
      </p>

      <section className="card">
        <h3>Actions</h3>
        {actions.length === 0 ? (
          <p className="muted">No further actions: this order is {statusLabel(order.status).toLowerCase()}.</p>
        ) : (
          <>
            {actions.some((a) => a.needsReason) && (
              <div className="field">
                <label htmlFor="reason">Reason (required to reject a return)</label>
                <input id="reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
              </div>
            )}
            <div className="actions">
              {actions.map((a) => (
                <button key={a.to} type="button" className={`btn ${a.danger ? 'btn-danger' : ''}`} disabled={busy} onClick={() => void run(a)}>
                  {a.label}
                </button>
              ))}
            </div>
          </>
        )}
        {order.status === 'placed' && <p className="muted small">Awaiting payment: only the payment provider's signed webhook can mark an order paid.</p>}
        {actionError && <p className="form-error" role="alert">{actionError}</p>}
      </section>

      <section className="card">
        <h3>Items</h3>
        <ul className="plain">
          {order.items.map((i) => (
            <li key={i.productId} className="line-row">
              <span>
                {i.name} <span className="muted">× {i.quantity} @ {formatPaise(i.unitPricePaise)}</span>
              </span>
              <span>{formatPaise(i.lineTotalPaise)}</span>
            </li>
          ))}
        </ul>
        <p className="small">
          Subtotal {formatPaise(order.subtotalPaise)}
          {order.discountPaise > 0 && <> · coupon {order.couponCode} −{formatPaise(order.discountPaise)}</>}
        </p>
      </section>

      <section className="card">
        <h3>Ship to</h3>
        <address>
          {order.shippingAddress.fullName}, {order.shippingAddress.line1}, {order.shippingAddress.city}, {order.shippingAddress.state} {order.shippingAddress.postalCode} · {order.shippingAddress.phone}
        </address>
      </section>

      {order.return && (
        <section className="card">
          <h3>Return</h3>
          <p>
            <strong>{order.return.status}</strong>: {order.return.reason}
          </p>
          {order.return.adminNote && <p className="small">Note: {order.return.adminNote}</p>}
        </section>
      )}

      <section className="card">
        <h3>History</h3>
        <ol className="timeline">
          {order.history.map((h, i) => (
            <li key={i}>
              <strong>{statusLabel(h.to)}</strong> <span className="muted small">by {h.actor} · {new Date(h.at).toLocaleString()}</span>
              {h.reason && <div className="muted small">{h.reason}</div>}
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}
