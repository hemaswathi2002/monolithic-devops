import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { listOrders } from '../api/orders';
import type { OrderSummary, Page } from '../api/types';
import { Pagination } from '../components/Pagination';
import { StatusBadge } from '../components/StatusBadge';
import { formatPaise } from '../lib/money';

export function OrdersPage() {
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Number(params.get('page') ?? '1') || 1);
  const [data, setData] = useState<Page<OrderSummary> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    listOrders({ page }, controller.signal)
      .then(setData)
      .catch((err: unknown) => !controller.signal.aborted && setError(err instanceof ApiError ? err.message : 'Cannot reach the server'));
    return () => controller.abort();
  }, [page]);

  return (
    <>
      <h1>My orders</h1>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {!data && !error && <p className="muted">Loading…</p>}
      {data?.items.length === 0 && (
        <p className="muted">
          You have not placed any orders yet. <Link to="/products">Start shopping</Link>
        </p>
      )}
      <ul className="cart-lines">
        {data?.items.map((o) => (
          <li key={o.id} className="card">
            <div className="order-head">
              <Link to={`/orders/${o.id}`}>
                <strong>Order {o.id.slice(-8).toUpperCase()}</strong>
              </Link>
              <StatusBadge status={o.status} />
              <span className="grow" />
              <strong>{formatPaise(o.totalPaise)}</strong>
            </div>
            <p className="muted small">
              {new Date(o.createdAt).toLocaleString()} · {o.itemCount} {o.itemCount === 1 ? 'item' : 'items'}
            </p>
            <p className="small">{o.items.map((i) => `${i.name} × ${i.quantity}`).join(', ')}</p>
          </li>
        ))}
      </ul>
      {data && <Pagination page={data.page} totalPages={data.totalPages} total={data.total} onChange={(p) => setParams(p === 1 ? {} : { page: String(p) })} />}
    </>
  );
}
