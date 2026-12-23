import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { listCategories, listProducts } from '../api/catalog';
import { ApiError } from '../api/client';
import type { Category, Page, Product } from '../api/types';
import { Pagination } from '../components/Pagination';
import { ProductImage } from '../components/ProductImage';
import { formatPaise, rupeesToPaise } from '../lib/money';

type Sort = 'newest' | 'price_asc' | 'price_desc';

export function ProductsPage() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const category = params.get('category') ?? '';
  const sort = (params.get('sort') ?? 'newest') as Sort;
  const page = Math.max(1, Number(params.get('page') ?? '1') || 1);
  const minRupees = params.get('min') ?? '';
  const maxRupees = params.get('max') ?? '';

  const [search, setSearch] = useState(q);
  const [categories, setCategories] = useState<Category[]>([]);
  const [data, setData] = useState<Page<Product> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setSearch(q), [q]);

  useEffect(() => {
    const controller = new AbortController();
    listCategories(controller.signal)
      .then((res) => setCategories(res.items))
      .catch(() => undefined); // filters still work without the category list
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    const min = rupeesToPaise(minRupees);
    const max = rupeesToPaise(maxRupees);
    listProducts(
      {
        ...(q ? { q } : {}),
        ...(category ? { category } : {}),
        ...(min !== null ? { minPrice: min } : {}),
        ...(max !== null ? { maxPrice: max } : {}),
        sort,
        page,
        pageSize: 12,
      },
      controller.signal,
    )
      .then(setData)
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof ApiError ? err.message : 'Cannot reach the server');
      });
    return () => controller.abort();
  }, [q, category, sort, page, minRupees, maxRupees]);

  function update(changes: Record<string, string | null>, resetPage = true) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (resetPage) next.delete('page');
    setParams(next);
  }

  function submitSearch(event: FormEvent) {
    event.preventDefault();
    update({ q: search.trim() || null });
  }

  const topLevel = categories.filter((c) => c.parentId === null);

  return (
    <>
      <h1>Shop</h1>
      <form className="filters" onSubmit={submitSearch} role="search">
        <input type="search" aria-label="Search products" placeholder="Search products…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button className="btn" type="submit">
          Search
        </button>
      </form>

      <div className="filters">
        <label>
          Category{' '}
          <select value={category} onChange={(e) => update({ category: e.target.value || null })}>
            <option value="">All</option>
            {topLevel.map((parent) => (
              <optgroup key={parent.id} label={parent.name}>
                <option value={parent.slug}>All {parent.name}</option>
                {categories
                  .filter((c) => c.parentId === parent.id)
                  .map((child) => (
                    <option key={child.id} value={child.slug}>
                      {child.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
        <label>
          Sort{' '}
          <select value={sort} onChange={(e) => update({ sort: e.target.value === 'newest' ? null : e.target.value })}>
            <option value="newest">Newest</option>
            <option value="price_asc">Price: low to high</option>
            <option value="price_desc">Price: high to low</option>
          </select>
        </label>
        <label>
          Min ₹ <input className="narrow-input" inputMode="numeric" value={minRupees} onChange={(e) => update({ min: e.target.value || null })} />
        </label>
        <label>
          Max ₹ <input className="narrow-input" inputMode="numeric" value={maxRupees} onChange={(e) => update({ max: e.target.value || null })} />
        </label>
        {(q || category || minRupees || maxRupees) && (
          <button type="button" className="btn btn-small btn-secondary" onClick={() => setParams(new URLSearchParams())}>
            Clear filters
          </button>
        )}
      </div>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {!data && !error && <p className="muted">Loading…</p>}
      {data && data.items.length === 0 && <p className="muted">No products match your search.</p>}

      <ul className="product-grid">
        {data?.items.map((p) => (
          <li key={p.id} className="card product-card">
            <Link to={`/products/${p.slug}`} className="product-link">
              <ProductImage product={p} />
              <strong>{p.name}</strong>
            </Link>
            <span className="muted small">{p.category.name}</span>
            <span className="price">{formatPaise(p.pricePaise)}</span>
            {p.inStock ? (
              p.available <= 5 ? <span className="stock low">Only {p.available} left</span> : <span className="stock ok">In stock</span>
            ) : (
              <span className="stock out">Out of stock</span>
            )}
          </li>
        ))}
      </ul>

      {data && <Pagination page={data.page} totalPages={data.totalPages} total={data.total} onChange={(p) => update({ page: p === 1 ? null : String(p) }, false)} />}
    </>
  );
}
