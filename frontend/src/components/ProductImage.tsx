import type { Product } from '../api/types';

const COLORS = ['#dbeafe', '#dcfce7', '#fef9c3', '#fee2e2', '#ede9fe', '#cffafe', '#ffedd5'];

/** Seed products have no photos, so show a colored tile with the product's initials. */
export function ProductImage({ product, size = 'card' }: { product: Pick<Product, 'name' | 'imageUrl' | 'sku'>; size?: 'card' | 'large' }) {
  if (product.imageUrl) return <img className={`product-img ${size}`} src={product.imageUrl} alt={product.name} loading="lazy" />;
  const hash = [...product.sku].reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
  const initials = product.name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('');
  return (
    <div className={`product-img placeholder ${size}`} style={{ background: COLORS[hash % COLORS.length] ?? '#eee' }} role="img" aria-label={product.name}>
      {initials}
    </div>
  );
}
