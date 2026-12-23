import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { cancelOrder, getOrder, requestReturn, simulatePayment } from '../api/orders';
import type { OrderDetail } from '../api/types';
import { refreshCart } from '../cart/cartStore';
import { PaymentBadge, StatusBadge, statusLabel } from '../components/StatusBadge';
import { formatPaise } from '../lib/money';

function useCountdown(until: string | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [until]);
  return until ? Math.max(0, Math.floor((new Date(until).getTime() - now) / 1000)) : null;
}

export function OrderPage() {
  const { id = '' } = useParams();
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [returnReason, setReturnReason] = useState('');
  const [showReturn, setShowReturn] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        setOrder(await getOrder(id, signal));
        setError(null);
      } catch (err) {
        if (!signal?.aborted) setError(err instanceof ApiError && err.status === 404 ? 'Order not found.' : 'Could not load this order.');
      }
    },
    [id],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const secondsLeft = useCountdown(order?.status === 'placed' ? order.reservationExpiresAt : null);

  async function act(action: () => Promise<unknown>, success?: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      if (success) setNotice(success);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Cannot reach the server');
    } finally {
      await load();
      void refreshCart();
      setBusy(false);
    }
  }

  function handleReturn(event: FormEvent) {
    event.preventDefault();
    void act(async () => {
      setOrder(await requestReturn(id, returnReason));
      setShowReturn(false);
      setReturnReason('');
    }, 'Return requested. We will review it shortly.');
  }

  if (error && !order) {
    return (
      <section className="card narrow">
        <h1>{error}</h1>
        <Link to="/orders">Back to my orders</Link>
      </section>
    );
  }
  if (!order) return <p className="muted">Loading…</p>;

  const pendingPayment = order.status === 'placed' && order.payment?.status === 'pending' ? order.payment : null;
  const a = order.shippingAddress;

  return (
    <>
      <p className="small">
        <Link to="/orders">My orders</Link> ›
      </p>
      <div className="order-head">
        <h1>Order {order.id.slice(-8).toUpperCase()}</h1>
        <StatusBadge status={order.status} />
      </div>
      <p className="muted small">Placed {new Date(order.createdAt).toLocaleString()}</p>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="form-ok" role="status">
          {notice}
        </p>
      )}

      {pendingPayment && (
        <section className="card pay-card" aria-live="polite">
          <h2>Complete your payment</h2>
          <p>
            Amount due <strong>{formatPaise(pendingPayment.amountPaise)}</strong>.{' '}
            {secondsLeft !== null && (secondsLeft > 0 ? <>Your items are held for <strong>{Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, '0')}</strong>.</> : <span className="form-error">The hold has expired. The order will be cancelled shortly.</span>)}
          </p>
          <p className="muted small">This is a simulated payment page. Choose what the pretend payment provider should report.</p>
          <div className="actions">
            <button type="button" className="btn" disabled={busy} onClick={() => void act(() => simulatePayment(pendingPayment.id, 'succeeded'), 'Payment successful. Thank you!')}>
              Pay {formatPaise(pendingPayment.amountPaise)} (success)
            </button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void act(() => simulatePayment(pendingPayment.id, 'failed'), 'The payment failed. Your cart is still saved so you can try again.')}>
              Simulate a failed payment
            </button>
          </div>
        </section>
      )}

      {order.status === 'payment_failed' && (
        <section className="card">
          <p className="form-error">The payment failed, so this order was closed and your items were released.</p>
          <Link to="/cart" className="btn">
            Back to my cart
          </Link>
        </section>
      )}

      <section className="card">
        <h2>Items</h2>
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
        <dl className="totals">
          <dt>Subtotal</dt>
          <dd>{formatPaise(order.subtotalPaise)}</dd>
          {order.discountPaise > 0 && (
            <>
              <dt>Coupon {order.couponCode}</dt>
              <dd className="form-ok">− {formatPaise(order.discountPaise)}</dd>
            </>
          )}
          <dt>
            <strong>Total</strong>
          </dt>
          <dd>
            <strong>{formatPaise(order.totalPaise)}</strong>
          </dd>
        </dl>
        {order.payment && (
          <p className="small">
            Payment <PaymentBadge status={order.payment.status} />
            {order.payment.refundedPaise > 0 && <> · refunded {formatPaise(order.payment.refundedPaise)}</>}
          </p>
        )}
      </section>

      <section className="card">
        <h2>Delivery address</h2>
        <address>
          <strong>{a.fullName}</strong>
          <br />
          {a.line1}
          {a.line2 ? `, ${a.line2}` : ''}
          <br />
          {a.city}, {a.state} {a.postalCode}, {a.country}
          <br />
          <span className="muted">Phone {a.phone}</span>
        </address>
      </section>

      <section className="card">
        <h2>Tracking</h2>
        <ol className="timeline">
          {order.history.map((h, i) => (
            <li key={i}>
              <strong>{statusLabel(h.to)}</strong>
              <span className="muted small"> · {new Date(h.at).toLocaleString()}</span>
              {h.reason && <div className="muted small">{h.reason}</div>}
            </li>
          ))}
        </ol>
      </section>

      {order.return && (
        <section className="card">
          <h2>Return</h2>
          <p>
            Status: <strong>{order.return.status}</strong>
          </p>
          <p className="small">Your reason: {order.return.reason}</p>
          {order.return.adminNote && <p className="small">Note from us: {order.return.adminNote}</p>}
          {order.return.status === 'refunded' && <p className="form-ok">Refunded {formatPaise(order.payment?.refundedPaise ?? 0)}.</p>}
        </section>
      )}

      {(order.canCancel || order.canReturn) && (
        <section className="card">
          <h2>Need to change something?</h2>
          {order.canCancel && (
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={() => {
                if (window.confirm(order.status === 'placed' ? 'Cancel this order?' : 'Cancel this order? You will be refunded.')) void act(() => cancelOrder(order.id), 'Order cancelled.');
              }}
            >
              Cancel order
            </button>
          )}
          {order.canReturn && !showReturn && (
            <button type="button" className="btn btn-secondary" onClick={() => setShowReturn(true)}>
              Return this order
            </button>
          )}
          {order.canReturn && showReturn && (
            <form onSubmit={handleReturn}>
              <label htmlFor="return-reason">Why are you returning it?</label>
              <textarea id="return-reason" rows={3} value={returnReason} onChange={(e) => setReturnReason(e.target.value)} required minLength={3} maxLength={500} />
              <div className="actions">
                <button type="submit" className="btn" disabled={busy || returnReason.trim().length < 3}>
                  Request return
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setShowReturn(false)}>
                  Cancel
                </button>
              </div>
              <p className="muted small">Returns are accepted within 7 days of delivery. Your refund is issued after we receive the items.</p>
            </form>
          )}
        </section>
      )}
    </>
  );
}
