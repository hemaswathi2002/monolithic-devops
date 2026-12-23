import { apiRequest } from './client';
import type { Address, AddressInput, Page, User } from './types';

export function updateProfile(fullName: string): Promise<User> {
  return apiRequest<User>('/me', { method: 'PATCH', body: { fullName }, auth: true });
}

export function listAddresses(signal?: AbortSignal): Promise<Page<Address>> {
  return apiRequest<Page<Address>>('/me/addresses?page=1&pageSize=50', { auth: true, ...(signal ? { signal } : {}) });
}

export function createAddress(input: AddressInput): Promise<Address> {
  return apiRequest<Address>('/me/addresses', { method: 'POST', body: input, auth: true });
}

export function updateAddress(id: string, input: Partial<AddressInput>): Promise<Address> {
  return apiRequest<Address>(`/me/addresses/${id}`, { method: 'PATCH', body: input, auth: true });
}

export function deleteAddress(id: string): Promise<void> {
  return apiRequest<void>(`/me/addresses/${id}`, { method: 'DELETE', auth: true });
}
