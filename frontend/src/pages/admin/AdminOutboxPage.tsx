import { useState } from 'react';
import { outbox, retryOutbox } from '../../api/admin';
import { Pagination } from '../../components/Pagination';
import { errorText, useLoad } from '../../lib/useLoad';

export function AdminOutboxPage() {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const { data, error, reload } = useLoad((signal) => outbox({ page, ...(status ? { status } : {}) }, signal), [page, status]);
  const [message, setMessage] = useState<string | null>(null);

  async function retry(id: string) {
    try {
      await retryOutbox(id);
      setMessage('Queued again.');
    } catch (err) {
      setMessage(errorText(err));
    } finally {
      reload();
    }
  }

  return (
    <>
      <p className="muted small">Order events are saved in the same database transaction as the order change, then delivered in the background (at least once, with retries).</p>
      <div className="filters">
        <label>
          Status{' '}
          <select value={status} onChange={(e) => { setPage(1); setStatus(e.target.value); }}>
            <option value="">All</option>
            <option value="pending">Pending</option>
            <option value="sent">Sent</option>
            <option value="failed">Failed</option>
          </select>
        </label>
        <button type="button" className="btn btn-small btn-secondary" onClick={reload}>
          Refresh
        </button>
      </div>
      {message && <p className="form-ok" role="status">{message}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>When</th>
                <th>Event</th>
                <th>Entity</th>
                <th>Status</th>
                <th>Tries</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.items.map((e) => (
                <tr key={e.id}>
                  <td className="nowrap">{new Date(e.createdAt).toLocaleString()}</td>
                  <td>{e.eventType}</td>
                  <td className="muted small">
                    {e.aggregateType} {e.aggregateId.slice(-8)}
                  </td>
                  <td>
                    <span className={`pill ${e.status === 'sent' ? 'ok' : e.status === 'failed' ? 'bad' : 'warn'}`}>{e.status}</span>
                    {e.lastError && <div className="form-error small">{e.lastError}</div>}
                  </td>
                  <td>{e.attempts}</td>
                  <td>
                    {e.status === 'failed' && (
                      <button type="button" className="btn btn-small btn-secondary" onClick={() => void retry(e.id)}>
                        Retry
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {data.items.length === 0 && (
                <tr>
                  <td colSpan={6} className="muted">
                    No events.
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
