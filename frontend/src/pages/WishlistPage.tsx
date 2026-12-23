import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '../api/client';
import type { WishlistItem } from '../api/types';
import { listWishlist, removeFromWishlist } from '../api/wishlist';
import { addItem } from '../cart/cartStore';
import { ProductImage } from '../components/ProductImage';
import { formatPaise } from '../lib/money';

export function WishlistPage() {
  const [items, setItems] = useState<WishlistItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      setItems((await listWishlist(signal)).items);
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof ApiError ? err.message : 'Cannot reach the server');
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function act(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Cannot reach the server');
    }
  }

  return (
    <>
      <h1>Saved for later</h1>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {items === null && !error && <p className="muted">Loading…</p>}
      {items?.length === 0 && (
        <p className="muted">
          Nothing saved yet. <Link to="/products">Browse products</Link>
        </p>
      )}
      <ul className="cart-lines">
        {items?.map((item) => (
          <li key={item.productId} className="card cart-line">
            <ProductImage product={{ name: item.name, imageUrl: item.imageUrl, sku: item.name }} />
            <div className="grow">
              <Link to={`/products/${item.slug}`}>
                <strong>{item.name}</strong>
              </Link>
              <div className="price">{formatPaise(item.pricePaise)}</div>
              <div className={item.inStock ? 'stock ok' : 'stock out'}>{item.inStock ? 'In stock' : 'Out of stock'}</div>
              <div className="actions">
                <button type="button" className="btn btn-small" disabled={!item.inStock} onClick={() => void act(() => addItem(item.productId, 1))}>
                  Add to cart
                </button>
                <button type="button" className="btn btn-small btn-secondary" onClick={() => void act(() => removeFromWishlist(item.productId))}>
                  Remove
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
