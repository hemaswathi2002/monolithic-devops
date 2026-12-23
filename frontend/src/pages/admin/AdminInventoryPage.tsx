import { useState, type FormEvent } from 'react';
import { adjustStock, adminStock } from '../../api/admin';
import type { StockItem } from '../../api/types';
import { Pagination } from '../../components/Pagination';
import { errorText, useLoad } from '../../lib/useLoad';

export function AdminInventoryPage() {
  const [page, setPage] = useState(1);
  const [lowOnly, setLowOnly] = useState(false);
  const { data, error, reload } = useLoad((signal) => adminStock({ page, lowStock: lowOnly }, signal), [page, lowOnly]);
  const [target, setTarget] = useState<StockItem | null>(null);
  const [delta, setDelta] = useState('');
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!target) return;
    const n = Number(delta);
    if (!Number.isInteger(n) || n === 0) return setMessage({ kind: 'error', text: 'Enter a whole number other than 0 (negative removes stock).' });
    setBusy(true);
    setMessage(null);
    try {
      const after = await adjustStock(target.productId, n, reason.trim());
      setMessage({ kind: 'ok', text: `${after.name}: on hand is now ${after.onHand}. Recorded in the audit log.` });
      setTarget(null);
      setDelta('');
      setReason('');
    } catch (err) {
      setMessage({ kind: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
      reload();
    }
  }

  return (
    <>
      <div className="filters">
        <label className="check">
          <input type="checkbox" checked={lowOnly} onChange={(e) => { setPage(1); setLowOnly(e.target.checked); }} /> Low stock only
        </label>
      </div>
      {message && <p className={message.kind === 'ok' ? 'form-ok' : 'form-error'} role={message.kind === 'ok' ? 'status' : 'alert'}>{message.text}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}

      {target && (
        <form className="card" onSubmit={(e) => void submit(e)}>
          <h3>Adjust stock: {target.name}</h3>
          <p className="muted small">
            On hand {target.onHand} · reserved by open orders {target.reserved}. Stock cannot go below what is reserved.
          </p>
          <div className="row">
            <div className="field">
              <label htmlFor="delta">Change (+ add / − remove)</label>
              <input id="delta" inputMode="numeric" value={delta} onChange={(e) => setDelta(e.target.value)} autoFocus />
            </div>
            <div className="field">
              <label htmlFor="why">Reason</label>
              <input id="why" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Supplier delivery #4471" />
            </div>
          </div>
          <div className="actions">
            <button className="btn" type="submit" disabled={busy || reason.trim().length < 3 || !delta}>
              Apply
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => setTarget(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Product</th>
                <th>On hand</th>
                <th>Reserved</th>
                <th>Available</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.items.map((s) => (
                <tr key={s.productId}>
                  <td>
                    {s.name ?? s.productId} <span className="muted small">{s.sku}</span>
                  </td>
                  <td>{s.onHand}</td>
                  <td>{s.reserved}</td>
                  <td>
                    {s.available} {s.isLow && <span className="pill warn">Low</span>}
                  </td>
                  <td>
                    <button type="button" className="btn btn-small btn-secondary" onClick={() => setTarget(s)}>
                      Adjust
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pagination page={data.page} totalPages={data.totalPages} total={data.total} onChange={setPage} />}
    </>
  );
}
