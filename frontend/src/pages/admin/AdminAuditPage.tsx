import { useState } from 'react';
import { auditLogs } from '../../api/admin';
import { Pagination } from '../../components/Pagination';
import { useLoad } from '../../lib/useLoad';

const ENTITY_TYPES = ['product', 'category', 'coupon', 'order', 'outbox'];

export function AdminAuditPage() {
  const [page, setPage] = useState(1);
  const [entityType, setEntityType] = useState('');
  const [action, setAction] = useState('');
  const { data, error } = useLoad(
    (signal) => auditLogs({ page, ...(entityType ? { entityType } : {}), ...(action.trim() ? { action: action.trim() } : {}) }, signal),
    [page, entityType, action],
  );

  return (
    <>
      <p className="muted small">Every price, stock, coupon and order-status change is recorded here with who did it, and cannot be edited or deleted.</p>
      <div className="filters">
        <label>
          Type{' '}
          <select value={entityType} onChange={(e) => { setPage(1); setEntityType(e.target.value); }}>
            <option value="">All</option>
            {ENTITY_TYPES.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
        <label>
          Action <input value={action} onChange={(e) => { setPage(1); setAction(e.target.value); }} placeholder="e.g. product.price_changed" />
        </label>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>Action</th>
                <th>Entity</th>
                <th>Change</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((e) => (
                <tr key={e.id}>
                  <td className="nowrap">{new Date(e.createdAt).toLocaleString()}</td>
                  <td>{e.actorRole}</td>
                  <td>{e.action}</td>
                  <td className="muted small">
                    {e.entityType} {e.entityId.slice(-8)}
                  </td>
                  <td>
                    <code className="small">{e.before !== null ? JSON.stringify(e.before) : '—'}</code> → <code className="small">{e.after !== null ? JSON.stringify(e.after) : '—'}</code>
                  </td>
                </tr>
              ))}
              {data.items.length === 0 && (
                <tr>
                  <td colSpan={5} className="muted">
                    No entries.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pagination page={data.page} totalPages={data.totalPages} total={data.total} onChange={setPage} />}
    </>
  );
}
