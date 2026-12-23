import { randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { cartSeeds } from '../../seed/cart.js';
import { catalogSeeds, productId } from '../../seed/catalog.js';
import { inventorySeeds } from '../../seed/inventory.js';
import { runSeeds } from '../../seed/runner.js';
import { signPayload } from '../../src/modules/payment-sim/index.js';
import { bearer, register, STRONG_PASSWORD, validAddress, type Registered, type TestContext } from './app.js';
import { TEST_WEBHOOK_SECRET } from './env.js';

/** Product ids from the demo catalog (prices in paise). */
export const P = {
  KETTLE: productId('HOM-KET-01'), // 119_900
  SHOES: productId('FTW-RUN-01'), // 299_900
  TEE: productId('MEN-TEE-01'), // 49_900
  LAST: productId('SPT-LAST-05'), // 499_900, stock 2
  PHONE: productId('MOB-NOVA-128'), // 1_899_900
} as const;

/** Fresh database state with the demo catalog, stock and coupons loaded. */
export async function resetShop(t: TestContext): Promise<void> {
  await t.reset();
  await runSeeds(t.db, [...catalogSeeds, ...inventorySeeds, ...cartSeeds]);
}

export interface Shopper extends Registered {
  addressId: string;
}

/** A registered customer with one saved address. */
export async function shopper(t: TestContext): Promise<Shopper> {
  const user = await register(t.app);
  const res = await t.app.inject({ method: 'POST', url: '/api/v1/me/addresses', headers: bearer(user.accessToken), payload: validAddress() });
  if (res.statusCode !== 201) throw new Error(`address failed: ${res.body}`);
  return { ...user, addressId: res.json().id };
}

/** An admin: a customer promoted in the database, then signed in again so the token carries the role. */
export async function adminUser(t: TestContext): Promise<Registered> {
  const user = await register(t.app);
  await t.db.query("UPDATE identity.users SET role = 'admin' WHERE id = $1", [user.userId]);
  const res = await t.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: user.email, password: STRONG_PASSWORD } });
  return { ...user, accessToken: res.json().accessToken };
}

export const api = (t: TestContext, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, user?: { accessToken: string }, payload?: object, headers: Record<string, string> = {}) =>
  t.app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { ...(user ? bearer(user.accessToken) : {}), ...headers },
    ...(payload ? { payload } : {}),
  });

export async function addToCart(t: TestContext, user: Shopper, product: string, quantity = 1): Promise<void> {
  const res = await api(t, 'POST', '/cart/items', user, { productId: product, quantity });
  if (res.statusCode !== 200) throw new Error(`add to cart failed: ${res.body}`);
}

export const newKey = (): string => `key-${randomUUID()}`;

export const checkout = (t: TestContext, user: Shopper, key: string = newKey(), addressId: string = user.addressId) =>
  api(t, 'POST', '/checkout', user, { addressId }, { 'idempotency-key': key });

export interface Placed {
  orderId: string;
  paymentId: string;
  totalPaise: number;
}

/** Cart -> checkout, expecting success. */
export async function placeOrder(t: TestContext, user: Shopper, items: readonly [string, number][]): Promise<Placed> {
  for (const [product, quantity] of items) await addToCart(t, user, product, quantity);
  const res = await checkout(t, user);
  if (res.statusCode !== 201) throw new Error(`checkout failed: ${res.statusCode} ${res.body}`);
  const body = res.json<{ order: { id: string; totalPaise: number }; payment: { id: string } }>();
  return { orderId: body.order.id, paymentId: body.payment.id, totalPaise: body.order.totalPaise };
}

export const simulate = (t: TestContext, user: Shopper, paymentId: string, outcome: 'succeeded' | 'failed') =>
  api(t, 'POST', `/payment-sim/payments/${paymentId}/simulate`, user, { outcome });

export async function placeAndPay(t: TestContext, user: Shopper, items: readonly [string, number][]): Promise<Placed> {
  const placed = await placeOrder(t, user, items);
  const paid = await simulate(t, user, placed.paymentId, 'succeeded');
  if (paid.statusCode !== 200) throw new Error(`payment failed: ${paid.body}`);
  return placed;
}

export const getOrder = async (t: TestContext, user: { accessToken: string }, orderId: string) => (await api(t, 'GET', `/orders/${orderId}`, user)).json();

/** A correctly signed provider webhook, as the real provider would send it. */
export function signedWebhook(event: Record<string, unknown>, secret: string = TEST_WEBHOOK_SECRET): { payload: string; headers: Record<string, string> } {
  const payload = JSON.stringify(event);
  return { payload, headers: { 'content-type': 'application/json', 'x-signature': signPayload(secret, payload) } };
}

export const sendWebhook = (t: TestContext, event: Record<string, unknown>): Promise<LightMyRequestResponse> => {
  const { payload, headers } = signedWebhook(event);
  return t.app.inject({ method: 'POST', url: '/api/v1/webhooks/payment', headers, payload });
};

export const webhookEvent = (paymentId: string, type: 'payment.succeeded' | 'payment.failed', extra: Record<string, unknown> = {}) => ({
  id: `evt_${randomUUID()}`,
  type,
  paymentId,
  createdAt: new Date().toISOString(),
  ...extra,
});

export async function stock(t: TestContext, product: string): Promise<{ onHand: number; reserved: number; available: number }> {
  const s = await t.app.modules.inventory.service.getStockFor(product);
  if (!s) throw new Error('no stock row');
  return s;
}

export const count = async (t: TestContext, sql: string, params: unknown[] = []): Promise<number> => Number((await t.db.query(sql, params)).rows[0]?.n ?? 0);
