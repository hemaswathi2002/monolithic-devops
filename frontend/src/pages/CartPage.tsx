import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError } from '../api/client';
import type { CartLine } from '../api/types';
import { useSession } from '../auth/useSession';
import { applyCoupon, removeCoupon, removeItem, setQuantity } from '../cart/cartStore';
import { useCart } from '../cart/useCart';
import { ProductImage } from '../components/ProductImage';
import { formatPaise } from '../lib/money';

const STATUS_TEXT: Record<CartLine['status'], string | null> = {
  ok: null,
  insufficient_stock: 'Not enough stock for this quantity',
  out_of_stock: 'Out of stock',
  unavailable: 'No longer available. Remove it to continue',
};

export function CartPage() {
  const { cart, loading } = useCart();
  const session = useSession();
  const navigate = useNavigate();
  const [couponCode, setCouponCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<unknown>) {
    setError(null);
    setBusy(true);
    try {
      await action();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Cannot reach the server');
    } finally {
      setBusy(false);
    }
  }

  function handleCoupon(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      await applyCoupon(couponCode);
      setCouponCode('');
    });
  }

  function handleCheckout() {
    navigate(session.status === 'authenticated' ? '/checkout' : '/login', { state: { from: '/checkout' } });
  }

  if (loading && !cart) return <p className="muted">Loading your cart…</p>;
  if (!cart || cart.items.length === 0) {
    return (
      <section className="card narrow">
        <h1>Your cart is empty</h1>
        <p>
          <Link to="/products">Browse products</Link>
        </p>
      </section>
    );
  }

  return (
    <>
      <h1>Your cart</h1>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <ul className="cart-lines">
        {cart.items.map((line) => (
          <li key={line.productId} className="card cart-line">
            <ProductImage product={{ name: line.name, imageUrl: line.imageUrl, sku: line.sku || line.name }} />
            <div className="grow">
              <Link to={`/products/${line.slug}`}>
                <strong>{line.name}</strong>
              </Link>
              <div className="muted small">{formatPaise(line.unitPricePaise)} each</div>
              {STATUS_TEXT[line.status] && <div className="form-error">{STATUS_TEXT[line.status]}</div>}
              <div className="actions">
                <label>
                  Qty{' '}
                  <select
                    value={line.quantity}
                    disabled={busy}
                    onChange={(e) => void run(() => setQuantity(line.productId, Number(e.target.value)))}
                    aria-label={`Quantity for ${line.name}`}
                  >
                    {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                </label>
                <button type="button" className="btn btn-small btn-danger" disabled={busy} onClick={() => void run(() => removeItem(line.productId))}>
                  Remove
                </button>
              </div>
            </div>
            <strong className="price">{formatPaise(line.lineTotalPaise)}</strong>
          </li>
        ))}
      </ul>

      <section className="card">
        <h2>Coupon</h2>
        {cart.coupon ? (
          <p>
            <strong>{cart.coupon.code}</strong> {cart.coupon.error ? <span className="form-error">{cart.coupon.error}</span> : <span className="form-ok">applied</span>}{' '}
            <button type="button" className="btn btn-small btn-secondary" disabled={busy} onClick={() => void run(removeCoupon)}>
              Remove
            </button>
          </p>
        ) : (
          <form className="filters" onSubmit={handleCoupon}>
            <input aria-label="Coupon code" placeholder="Enter coupon code" value={couponCode} onChange={(e) => setCouponCode(e.target.value)} />
            <button type="submit" className="btn btn-secondary" disabled={busy || !couponCode.trim()}>
              Apply
            </button>
          </form>
        )}
      </section>

      <section className="card">
        <h2>Summary</h2>
        <dl className="totals">
          <dt>Subtotal ({cart.itemCount} items)</dt>
          <dd>{formatPaise(cart.subtotalPaise)}</dd>
          {cart.discountPaise > 0 && (
            <>
              <dt>Discount</dt>
              <dd className="form-ok">− {formatPaise(cart.discountPaise)}</dd>
            </>
          )}
          <dt>
            <strong>Total</strong>
          </dt>
          <dd>
            <strong>{formatPaise(cart.totalPaise)}</strong>
          </dd>
        </dl>
        <p className="muted small">The total is calculated by our servers when you check out.</p>
        <button type="button" className="btn" disabled={busy || !cart.canCheckout} onClick={handleCheckout}>
          {session.status === 'authenticated' ? 'Proceed to checkout' : 'Sign in to check out'}
        </button>
        {!cart.canCheckout && <p className="form-error">Fix the highlighted items to continue.</p>}
      </section>
    </>
  );
}
