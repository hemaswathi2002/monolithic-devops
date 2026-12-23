import { useSyncExternalStore } from 'react';
import { getCartState, subscribeCart, type CartState } from './cartStore';

export function useCart(): CartState {
  return useSyncExternalStore(subscribeCart, getCartState, getCartState);
}
