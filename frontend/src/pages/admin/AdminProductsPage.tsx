import { useState, type FormEvent } from 'react';
import { adminProducts, createProduct, updateProduct } from '../../api/admin';
import { listCategories } from '../../api/catalog';
import { ApiError } from '../../api/client';
import type { Product } from '../../api/types';
import { Field } from '../../components/Field';
import { Pagination } from '../../components/Pagination';
import { formatPaise, rupeesToPaise } from '../../lib/money';
import { errorText, useLoad } from '../../lib/useLoad';

export function AdminProductsPage() {
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const { data, error, reload } = useLoad((signal) => adminProducts({ page, ...(search ? { q: search } : {}) }, signal), [page, search]);
  const { data: categories } = useLoad((signal) => listCategories(signal), []);
  const [message, setMessage] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [showNew, setShowNew] = useState(false);

  async function run(action: () => Promise<unknown>, okText: string) {
    setMessage(null);
    try {
      await action();
      setMessage(okText);
      setEditing(null);
    } catch (err) {
      setMessage(errorText(err));
    } finally {
      reload();
    }
  }

  function savePrice(p: Product) {
    const paise = rupeesToPaise(editing?.text ?? '');
    if (paise === null) return setMessage('Enter a valid price, for example 1499 or 1499.50');
    void run(() => updateProduct(p.id, { pricePaise: paise }), `Price of ${p.name} is now ${formatPaise(paise)} (recorded in the audit log).`);
  }

  return (
    <>
      <div className="filters">
        <form
          className="filters"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            setPage(1);
            setSearch(q.trim());
          }}
        >
          <input type="search" aria-label="Search products" placeholder="Search products…" value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn btn-secondary" type="submit">
            Search
          </button>
        </form>
        <button type="button" className="btn" onClick={() => setShowNew((v) => !v)}>
          {showNew ? 'Close' : 'New product'}
        </button>
      </div>
      {message && <p className="form-ok" role="status">{message}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {showNew && categories && <NewProductForm categories={categories.items} onCreated={() => { setShowNew(false); setMessage('Product created.'); reload(); }} />}

      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Product</th>
                <th>SKU</th>
                <th>Price</th>
                <th>Stock</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.items.map((p) => (
                <tr key={p.id} className={p.isActive ? '' : 'dim'}>
                  <td>{p.name}</td>
                  <td className="muted">{p.sku}</td>
                  <td>
                    {editing?.id === p.id ? (
                      <span className="inline-edit">
                        ₹ <input className="narrow-input" autoFocus aria-label={`New price for ${p.name}`} value={editing.text} onChange={(e) => setEditing({ id: p.id, text: e.target.value })} />
                        <button type="button" className="btn btn-small" onClick={() => savePrice(p)}>
                          Save
                        </button>
                        <button type="button" className="btn btn-small btn-secondary" onClick={() => setEditing(null)}>
                          ✕
                        </button>
                      </span>
                    ) : (
                      <button type="button" className="link-btn" onClick={() => setEditing({ id: p.id, text: String(p.pricePaise / 100) })}>
                        {formatPaise(p.pricePaise)}
                      </button>
                    )}
                  </td>
                  <td>{p.available}</td>
                  <td>{p.isActive ? <span className="pill ok">Active</span> : <span className="pill bad">Hidden</span>}</td>
                  <td>
                    <button type="button" className="btn btn-small btn-secondary" onClick={() => void run(() => updateProduct(p.id, { isActive: !p.isActive }), p.isActive ? `${p.name} is now hidden from the shop.` : `${p.name} is now visible.`)}>
                      {p.isActive ? 'Hide' : 'Show'}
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

function NewProductForm({ categories, onCreated }: { categories: { id: string; name: string; parentId: string | null }[]; onCreated: () => void }) {
  const [v, setV] = useState({ sku: '', name: '', description: '', price: '', stock: '0', categoryId: categories.find((c) => c.parentId)?.id ?? categories[0]?.id ?? '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (key: keyof typeof v) => (value: string) => setV((prev) => ({ ...prev, [key]: value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    setErrors({});
    setError(null);
    const pricePaise = rupeesToPaise(v.price);
    if (pricePaise === null) return setErrors({ price: 'Enter a valid price' });
    setSaving(true);
    try {
      await createProduct({ sku: v.sku.trim(), name: v.name.trim(), description: v.description.trim(), categoryId: v.categoryId, pricePaise, initialStock: Number(v.stock) || 0 });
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
      <h3>New product</h3>
      <div className="row">
        <Field label="SKU" value={v.sku} onChange={set('sku')} error={errors.sku} required />
        <Field label="Name" value={v.name} onChange={set('name')} error={errors.name} required />
      </div>
      <Field label="Description" value={v.description} onChange={set('description')} error={errors.description} />
      <div className="row">
        <Field label="Price (₹)" inputMode="decimal" value={v.price} onChange={set('price')} error={errors.price ?? errors.pricePaise} required />
        <Field label="Opening stock" inputMode="numeric" value={v.stock} onChange={set('stock')} error={errors.initialStock} />
      </div>
      <div className="field">
        <label htmlFor="cat">Category</label>
        <select id="cat" value={v.categoryId} onChange={(e) => set('categoryId')(e.target.value)}>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.parentId ? '— ' : ''}
              {c.name}
            </option>
          ))}
        </select>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="btn" type="submit" disabled={saving}>
        {saving ? 'Saving…' : 'Create product'}
      </button>
    </form>
  );
}
