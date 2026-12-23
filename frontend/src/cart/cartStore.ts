import { apiRequest } from '../api/client';
import type { Cart } from '../api/types';
import { getSessionState, subscribeSession } from '../auth/session';

/**
 * Cart state outside React. Prices and totals always come from the server: the browser only
 * sends product ids and quantities. Guests are identified by a secret token kept in localStorage
 * (it grants access to that anonymous cart only; the account session never uses it).
 */

const TOKEN_KEY = 'shopsphere.cartToken';

export interface CartState {
  cart: Cart | null;
  loading: boolean;
}

let state: CartState = { cart: null, loading: true };
const listeners = new Set<() => void>();

function setState(next: CartState): void {
  state = next;
  listeners.forEach((l) => l());
}

export const getCartState = (): CartState => state;
export function subscribeCart(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function guestToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function requestAuth(): { auth: true } | { headers: Record<string, string> } | Record<string, never> {
  if (getSessionState().status === 'authenticated') return { auth: true };
  const token = guestToken();
  return token ? { headers: { 'X-Cart-Token': token } } : {};
}

function apply(next: Cart): Cart {
  if (next.guestToken) {
    try {
      localStorage.setItem(TOKEN_KEY, next.guestToken);
    } catch {
      /* private mode: the guest cart lasts for this page only */
    }
  }
  setState({ cart: next, loading: false });
  return next;
}

export async function loadCart(): Promise<void> {
  try {
    apply(await apiRequest<Cart>('/cart', requestAuth()));
  } catch {
    setState({ cart: state.cart, loading: false });
  }
}

export const addItem = async (productId: string, quantity = 1): Promise<Cart> =>
  apply(await apiRequest<Cart>('/cart/items', { method: 'POST', body: { productId, quantity }, ...requestAuth() }));

export const setQuantity = async (productId: string, quantity: number): Promise<Cart> =>
  apply(await apiRequest<Cart>(`/cart/items/${productId}`, { method: 'PATCH', body: { quantity }, ...requestAuth() }));

export const removeItem = async (productId: string): Promise<Cart> =>
  apply(await apiRequest<Cart>(`/cart/items/${productId}`, { method: 'DELETE', ...requestAuth() }));

export const applyCoupon = async (code: string): Promise<Cart> =>
  apply(await apiRequest<Cart>('/cart/coupon', { method: 'POST', body: { code }, ...requestAuth() }));

export const removeCoupon = async (): Promise<Cart> =>
  apply(await apiRequest<Cart>('/cart/coupon', { method: 'DELETE', ...requestAuth() }));

/** After the order is placed or the cart changed elsewhere. */
export const refreshCart = loadCart;

// --- follow the session ---------------------------------------------------------
let lastStatus = getSessionState().status;

async function onSessionChange(): Promise<void> {
  const session = getSessionState();
  if (session.status === lastStatus) return;
  const previous = lastStatus;
  lastStatus = session.status;

  if (session.status === 'authenticated') {
    // A visitor who just signed in brings their guest cart along.
    const token = guestToken();
    if (token) {
      try {
        apply(await apiRequest<Cart>('/cart/merge', { method: 'POST', body: { guestToken: token }, auth: true }));
        localStorage.removeItem(TOKEN_KEY);
        return;
      } catch {
        /* fall through: just load the user's own cart */
      }
    }
    await loadCart();
  } else if (session.status === 'anonymous') {
    if (previous === 'authenticated') setState({ cart: null, loading: true }); // signed out: never show the previous user's cart
    await loadCart();
  }
}

subscribeSession(() => void onSessionChange());
// The session may already be settled by the time this module loads.
if (lastStatus !== 'loading') void loadCart();
