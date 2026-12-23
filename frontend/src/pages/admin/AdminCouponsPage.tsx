import { useState, type FormEvent } from 'react';
import { adminCoupons, createCoupon, updateCoupon } from '../../api/admin';
import { ApiError } from '../../api/client';
import { Field } from '../../components/Field';
import { Pagination } from '../../components/Pagination';
import { formatPaise, rupeesToPaise } from '../../lib/money';
import { errorText, useLoad } from '../../lib/useLoad';

export function AdminCouponsPage() {
  const [page, setPage] = useState(1);
  const { data, error, reload } = useLoad((signal) => adminCoupons({ page }, signal), [page]);
  const [message, setMessage] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);

  async function toggle(id: string, isActive: boolean) {
    try {
      await updateCoupon(id, { isActive });
      setMessage(isActive ? 'Coupon enabled.' : 'Coupon disabled.');
    } catch (err) {
      setMessage(errorText(err));
    } finally {
      reload();
    }
  }

  return (
    <>
      <p>
        <button type="button" className="btn" onClick={() => setShowNew((v) => !v)}>
          {showNew ? 'Close' : 'New coupon'}
        </button>
      </p>
      {message && <p className="form-ok" role="status">{message}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {showNew && <NewCouponForm onCreated={() => { setShowNew(false); setMessage('Coupon created.'); reload(); }} />}

      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Code</th>
                <th>Discount</th>
                <th>Min order</th>
                <th>Used</th>
                <th>Expires</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.items.map((c) => (
                <tr key={c.id} className={c.isActive ? '' : 'dim'}>
                  <td>
                    <strong>{c.code}</strong>
                    <div className="muted small">{c.description}</div>
                  </td>
                  <td>
                    {c.discountType === 'percent' ? `${c.discountValue}%` : formatPaise(c.discountValue)}
                    {c.maxDiscountPaise !== null && <span className="muted small"> (max {formatPaise(c.maxDiscountPaise)})</span>}
                  </td>
                  <td>{formatPaise(c.minOrderPaise)}</td>
                  <td>
                    {c.usedCount}
                    {c.usageLimit !== null ? ` / ${c.usageLimit}` : ''}
                  </td>
                  <td>{c.expiresAt ? new Date(c.expiresAt).toLocaleDateString() : '—'}</td>
                  <td>{c.isActive ? <span className="pill ok">Active</span> : <span className="pill bad">Off</span>}</td>
                  <td>
                    <button type="button" className="btn btn-small btn-secondary" onClick={() => void toggle(c.id, !c.isActive)}>
                      {c.isActive ? 'Disable' : 'Enable'}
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

function NewCouponForm({ onCreated }: { onCreated: () => void }) {
  const [v, setV] = useState({ code: '', description: '', type: 'percent', value: '10', max: '', min: '0', limit: '', perUser: '1' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (key: keyof typeof v) => (value: string) => setV((prev) => ({ ...prev, [key]: value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    setErrors({});
    setError(null);
    const isPercent = v.type === 'percent';
    const value = isPercent ? Number(v.value) : rupeesToPaise(v.value);
    const min = rupeesToPaise(v.min || '0');
    const max = v.max ? rupeesToPaise(v.max) : null;
    if (value === null || !Number.isFinite(value) || min === null || (v.max && max === null)) return setError('Check the amounts: use numbers like 500 or 499.50.');
    setSaving(true);
    try {
      await createCoupon({
        code: v.code.trim(),
        description: v.description.trim(),
        discountType: v.type,
        discountValue: value,
        ...(isPercent && max !== null ? { maxDiscountPaise: max } : {}),
        minOrderPaise: min,
        ...(v.limit ? { usageLimit: Number(v.limit) } : {}),
        ...(v.perUser ? { perUserLimit: Number(v.perUser) } : {}),
      });
      onCreated();
    } catch (err) {
      if (err instanceof ApiError && Object.keys(err.fieldErrors).length > 0) setErrors(err.fieldErrors);
      else setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="card" onSubmit={(e) => void submit(e)} noValidate>
      <h3>New coupon</h3>
      <div className="row">
        <Field label="Code" value={v.code} onChange={set('code')} error={errors.code} required hint="Letters and numbers, saved in upper case" />
        <Field label="Description" value={v.description} onChange={set('description')} error={errors.description} />
      </div>
      <div className="row">
        <div className="field">
          <label htmlFor="ctype">Type</label>
          <select id="ctype" value={v.type} onChange={(e) => set('type')(e.target.value)}>
            <option value="percent">Percent off</option>
            <option value="fixed">Fixed amount off</option>
          </select>
        </div>
        <Field label={v.type === 'percent' ? 'Percent (1-100)' : 'Amount off (₹)'} value={v.value} onChange={set('value')} error={errors.discountValue} required />
      </div>
      <div className="row">
        {v.type === 'percent' && <Field label="Maximum discount (₹, optional)" value={v.max} onChange={set('max')} error={errors.maxDiscountPaise} />}
        <Field label="Minimum order (₹)" value={v.min} onChange={set('min')} error={errors.minOrderPaise} />
      </div>
      <div className="row">
        <Field label="Total uses (blank = unlimited)" value={v.limit} onChange={set('limit')} error={errors.usageLimit} />
        <Field label="Uses per customer" value={v.perUser} onChange={set('perUser')} error={errors.perUserLimit} />
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="btn" type="submit" disabled={saving}>
        {saving ? 'Saving…' : 'Create coupon'}
      </button>
    </form>
  );
}
