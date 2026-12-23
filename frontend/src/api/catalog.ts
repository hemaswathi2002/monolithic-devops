import { apiRequest } from './client';
import type { Category, Page, Product } from './types';

export interface ProductQuery {
  q?: string;
  category?: string;
  minPrice?: number;
  maxPrice?: number;
  sort?: 'newest' | 'price_asc' | 'price_desc' | 'relevance';
  page?: number;
  pageSize?: number;
}

export function toQueryString(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export function listProducts(query: ProductQuery, signal?: AbortSignal): Promise<Page<Product>> {
  return apiRequest<Page<Product>>(`/products${toQueryString({ ...query })}`, signal ? { signal } : {});
}

export function getProduct(idOrSlug: string, signal?: AbortSignal): Promise<Product> {
  return apiRequest<Product>(`/products/${encodeURIComponent(idOrSlug)}`, signal ? { signal } : {});
}

export function listCategories(signal?: AbortSignal): Promise<Page<Category>> {
  return apiRequest<Page<Category>>('/categories?pageSize=100', signal ? { signal } : {});
}
