/** Mirrors the backend OpenAPI contract (http://localhost:<port>/docs). */

export type Role = 'customer' | 'admin';

export interface User {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  createdAt: string;
}

export interface AuthResponse {
  user: User;
  accessToken: string;
  tokenType: 'Bearer';
  /** Access token lifetime in seconds. */
  expiresIn: number;
}

export interface Address {
  id: string;
  fullName: string;
  phone: string;
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  isDefault: boolean;
  createdAt: string;
}

export type AddressInput = Omit<Address, 'id' | 'createdAt' | 'isDefault' | 'line2'> & {
  line2: string | null;
  isDefault?: boolean;
};

export interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface Category {
  id: string;
  name: string;
  slug: string;
  parentId: string | null;
}

export interface Product {
  id: string;
  sku: string;
  slug: string;
  name: string;
  description: string;
  /** Integer paise. */
  pricePaise: number;
  currency: 'INR';
  imageUrl: string | null;
  isActive: boolean;
  category: { id: string; name: string; slug: string };
  createdAt: string;
  available: number;
  inStock: boolean;
}

export interface CartLine {
  productId: string;
  sku: string;
  slug: string;
  name: string;
  imageUrl: string | null;
  unitPricePaise: number;
  quantity: number;
  lineTotalPaise: number;
  available: number;
  status: 'ok' | 'insufficient_stock' | 'out_of_stock' | 'unavailable';
}

export interface Cart {
  items: CartLine[];
  itemCount: number;
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  coupon: { code: string; discountPaise: number; error: string | null } | null;
  canCheckout: boolean;
  /** Only present when the server just created a guest cart. */
  guestToken?: string;
}

export interface WishlistItem {
  productId: string;
  slug: string;
  name: string;
  imageUrl: string | null;
  pricePaise: number;
  inStock: boolean;
  addedAt: string;
}
