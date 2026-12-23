import { Link, useSearchParams } from 'react-router-dom';
import { adminOrders } from '../../api/admin';
import type { OrderStatus } from '../../api/types';
import { Pagination } from '../../components/Pagination';
import { StatusBadge, statusLabel } from '../../components/StatusBadge';
import { formatPaise } from '../../lib/money';
import { useLoad } from '../../lib/useLoad';

const STATUSES: OrderStatus[] = ['placed', 'payment_failed', 'paid', 'packed', 'shipped', 'delivered', 'cancelled', 'return_requested', 'return_approved', 'return_rejected', 'returned', 'refunded'];

export function AdminOrdersPage() {
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Number(params.get('page') ?? '1') || 1);
  const status = (params.get('status') ?? '') as OrderStatus | '';
  const { data, error } = useLoad((signal) => adminOrders({ page, ...(status ? { status } : {}) }, signal), [page, status]);

  return (
    <>
      <div className="filters">
        <label>
          Status{' '}
          <select value={status} onChange={(e) => setParams(e.target.value ? { status: e.target.value } : {})}>
            <option value="">All</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {statusLabel(s)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Order</th>
                <th>Placed</th>
                <th>Items</th>
                <th>Total</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((o) => (
                <tr key={o.id}>
                  <td>
                    <Link to={`/admin/orders/${o.id}`}>{o.id.slice(-8).toUpperCase()}</Link>
                  </td>
                  <td>{new Date(o.createdAt).toLocaleString()}</td>
                  <td>{o.itemCount}</td>
                  <td>{formatPaise(o.totalPaise)}</td>
                  <td>
                    <StatusBadge status={o.status} />
                  </td>
                </tr>
              ))}
              {data.items.length === 0 && (
                <tr>
                  <td colSpan={5} className="muted">
                    No orders.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pagination page={data.page} totalPages={data.totalPages} total={data.total} onChange={(p) => setParams({ ...(status ? { status } : {}), ...(p > 1 ? { page: String(p) } : {}) })} />}
    </>
  );
}
