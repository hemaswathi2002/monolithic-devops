import { apiRequest } from './client';
import type { Page, WishlistItem } from './types';

export const listWishlist = (signal?: AbortSignal): Promise<Page<WishlistItem>> =>
  apiRequest<Page<WishlistItem>>('/wishlist?pageSize=100', { auth: true, ...(signal ? { signal } : {}) });

export const addToWishlist = (productId: string): Promise<void> => apiRequest<void>(`/wishlist/${productId}`, { method: 'PUT', auth: true });

export const removeFromWishlist = (productId: string): Promise<void> => apiRequest<void>(`/wishlist/${productId}`, { method: 'DELETE', auth: true });
