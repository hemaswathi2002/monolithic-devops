import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { addToWishlist, listWishlist, removeFromWishlist } from '../api/wishlist';
import { getProduct } from '../api/catalog';
import { ApiError } from '../api/client';
import type { Product } from '../api/types';
import { useSession } from '../auth/useSession';
import { addItem } from '../cart/cartStore';
import { ProductImage } from '../components/ProductImage';
import { formatPaise } from '../lib/money';

export function ProductPage() {
  const { slug = '' } = useParams();
  const session = useSession();
  const navigate = useNavigate();
  const [product, setProduct] = useState<Product | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [wished, setWished] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setProduct(null);
    setError(null);
    getProduct(slug, controller.signal)
      .then(setProduct)
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(err instanceof ApiError && err.status === 404 ? 'This product was not found.' : 'Cannot load this product.');
      });
    return () => controller.abort();
  }, [slug]);

  useEffect(() => {
    if (session.status !== 'authenticated' || !product) return setWished(false);
    const controller = new AbortController();
    listWishlist(controller.signal)
      .then((page) => setWished(page.items.some((i) => i.productId === product.id)))
      .catch(() => undefined);
    return () => controller.abort();
  }, [session.status, product]);

  async function handleAdd() {
    if (!product) return;
    setBusy(true);
    setMessage(null);
    try {
      await addItem(product.id, quantity);
      setMessage({ kind: 'ok', text: `Added ${quantity} to your cart.` });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : 'Cannot reach the server' });
    } finally {
      setBusy(false);
    }
  }

  async function toggleWishlist() {
    if (!product) return;
    if (session.status !== 'authenticated') return navigate('/login', { state: { from: `/products/${product.slug}` } });
    setBusy(true);
    try {
      if (wished) await removeFromWishlist(product.id);
      else await addToWishlist(product.id);
      setWished(!wished);
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : 'Cannot reach the server' });
    } finally {
      setBusy(false);
    }
  }

  if (error) {
    return (
      <section className="card narrow">
        <h1>{error}</h1>
        <Link to="/products">Back to the shop</Link>
      </section>
    );
  }
  if (!product) return <p className="muted">Loading…</p>;

  const maxQty = Math.max(1, Math.min(10, product.available));

  return (
    <>
      <p className="small">
        <Link to="/products">Shop</Link> › <Link to={`/products?category=${product.category.slug}`}>{product.category.name}</Link>
      </p>
      <div className="product-detail">
        <ProductImage product={product} size="large" />
        <div>
          <h1>{product.name}</h1>
          <p className="price big">{formatPaise(product.pricePaise)}</p>
          <p>{product.description}</p>
          <p className="muted small">SKU {product.sku}</p>
          {product.inStock ? (
            <p className={product.available <= 5 ? 'stock low' : 'stock ok'}>{product.available <= 5 ? `Only ${product.available} left` : 'In stock'}</p>
          ) : (
            <p className="stock out">Out of stock</p>
          )}
          <div className="actions">
            <label>
              Qty{' '}
              <select value={quantity} onChange={(e) => setQuantity(Number(e.target.value))} disabled={!product.inStock}>
                {Array.from({ length: maxQty }, (_, i) => i + 1).map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            <button type="button" className="btn" onClick={() => void handleAdd()} disabled={busy || !product.inStock}>
              Add to cart
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => void toggleWishlist()} disabled={busy} aria-pressed={wished}>
              {wished ? '♥ Saved' : '♡ Save for later'}
            </button>
          </div>
          {message && (
            <p className={message.kind === 'ok' ? 'form-ok' : 'form-error'} role={message.kind === 'ok' ? 'status' : 'alert'}>
              {message.text} {message.kind === 'ok' && <Link to="/cart">View cart</Link>}
            </p>
          )}
        </div>
      </div>
    </>
  );
}
