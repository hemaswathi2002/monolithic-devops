import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { listAddresses } from '../api/account';
import { ApiError } from '../api/client';
import { placeOrder } from '../api/orders';
import type { Address } from '../api/types';
import { refreshCart } from '../cart/cartStore';
import { useCart } from '../cart/useCart';
import { formatPaise } from '../lib/money';

/**
 * The browser sends ONLY the chosen address. The server reads the cart, prices every line from the
 * live catalog, applies the coupon, holds the stock and creates the order. Totals shown here are
 * what the server calculated for the cart, and the order will carry the server's final numbers.
 */
export function CheckoutPage() {
  const { cart, loading } = useCart();
  const navigate = useNavigate();
  const [addresses, setAddresses] = useState<Address[] | null>(null);
  const [addressId, setAddressId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // One Idempotency-Key per checkout attempt. Double clicks and retries reuse it, so they can only
  // ever create one order. It changes when the cart or address changes, and after a refused attempt.
  const attempt = useRef<{ signature: string; key: string } | null>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    listAddresses(controller.signal)
      .then((page) => {
        setAddresses(page.items);
        setAddressId((current) => current || (page.items.find((a) => a.isDefault) ?? page.items[0])?.id || '');
      })
      .catch(() => !controller.signal.aborted && setError('Could not load your addresses'));
    void refreshCart();
    return () => controller.abort();
  }, []);

  const signature = JSON.stringify([addressId, cart?.items.map((i) => [i.productId, i.quantity]), cart?.coupon?.code]);
  function currentKey(): string {
    if (attempt.current?.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() };
    return attempt.current.key;
  }

  async function handlePlaceOrder() {
    if (inFlight.current || !addressId) return; // a second click while the first is running does nothing
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const { order } = await placeOrder(addressId, currentKey());
      navigate(`/orders/${order.id}`, { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        // "Still in progress" and server errors may have succeeded: keep the key so a retry returns the same order.
        // Any other 4xx means this attempt is finished and failed: the next try needs a fresh key.
        if (err.status < 500 && err.code !== 'CHECKOUT_IN_PROGRESS') attempt.current = null;
        setError(describe(err));
        void refreshCart();
      } else {
        setError('We could not reach the server. Your order was not placed twice: you can safely try again.');
      }
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  if (loading && !cart) return <p className="muted">Loading…</p>;
  if (!cart || cart.items.length === 0) {
    return (
      <section className="card narrow">
        <h1>Nothing to check out</h1>
        <Link to="/products">Browse products</Link>
      </section>
    );
  }

  return (
    <>
      <h1>Checkout</h1>
      <section className="card">
        <h2>1. Delivery address</h2>
        {addresses === null && !error && <p className="muted">Loading…</p>}
        {addresses?.length === 0 && (
          <p>
            You have no saved address. <Link to="/account/addresses">Add one</Link>, then come back.
          </p>
        )}
        <ul className="radio-list">
          {addresses?.map((a) => (
            <li key={a.id}>
              <label className="radio-card">
                <input type="radio" name="address" checked={addressId === a.id} onChange={() => setAddressId(a.id)} />
                <span>
                  <strong>{a.fullName}</strong> {a.isDefault && <span className="badge">Default</span>}
                  <br />
                  {a.line1}
                  {a.line2 ? `, ${a.line2}` : ''}, {a.city}, {a.state} {a.postalCode}
                  <br />
                  <span className="muted">Phone {a.phone}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      </section>

      <section className="card">
        <h2>2. Review</h2>
        <ul className="plain">
          {cart.items.map((line) => (
            <li key={line.productId} className="line-row">
              <span>
                {line.name} × {line.quantity}
                {line.status !== 'ok' && <span className="form-error"> ({line.status.replace('_', ' ')})</span>}
              </span>
              <span>{formatPaise(line.lineTotalPaise)}</span>
            </li>
          ))}
        </ul>
        <dl className="totals">
          <dt>Subtotal</dt>
          <dd>{formatPaise(cart.subtotalPaise)}</dd>
          {cart.discountPaise > 0 && (
            <>
              <dt>Coupon {cart.coupon?.code}</dt>
              <dd className="form-ok">− {formatPaise(cart.discountPaise)}</dd>
            </>
          )}
          <dt>
            <strong>Total to pay</strong>
          </dt>
          <dd>
            <strong>{formatPaise(cart.totalPaise)}</strong>
          </dd>
        </dl>
        {cart.coupon?.error && <p className="form-error">Coupon problem: {cart.coupon.error}. <Link to="/cart">Fix it in your cart</Link></p>}
        <p className="muted small">We hold your items for 10 minutes while you pay. Payments in this demo are simulated; no real money is used.</p>

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button type="button" className="btn" onClick={() => void handlePlaceOrder()} disabled={submitting || !addressId || !cart.canCheckout}>
            {submitting ? 'Placing your order…' : `Place order · ${formatPaise(cart.totalPaise)}`}
          </button>
          <Link to="/cart" className="btn btn-secondary">
            Back to cart
          </Link>
        </div>
      </section>
    </>
  );
}

function describe(err: ApiError): string {
  switch (err.code) {
    case 'INSUFFICIENT_STOCK':
      return 'Sorry, one of the items just sold out or is low on stock. Please review your cart.';
    case 'PRODUCT_UNAVAILABLE':
    case 'COUPON_INVALID':
      return err.message;
    case 'CHECKOUT_IN_PROGRESS':
      return 'Your order is still being placed. Please wait a moment and check My orders before trying again.';
    case 'IDEMPOTENCY_KEY_REUSED':
      return 'Your cart changed while ordering. Please review it and try again.';
    default:
      return err.message;
  }
}
