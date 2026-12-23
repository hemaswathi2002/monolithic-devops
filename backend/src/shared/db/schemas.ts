/**
 * One PostgreSQL schema per backend module (README: "Modules").
 * No cross-schema foreign keys or joins. References across modules are plain UUIDs.
 */
export const MODULE_SCHEMAS = {
  identity: 'identity',
  catalog: 'catalog',
  inventory: 'inventory',
  cart: 'cart',
  order: 'orders',
  'payment-sim': 'payment',
  admin: 'admin',
  notification: 'notification',
} as const;

export type ModuleName = keyof typeof MODULE_SCHEMAS;
export type SchemaName = (typeof MODULE_SCHEMAS)[ModuleName];

export const ALL_SCHEMAS: readonly SchemaName[] = Object.values(MODULE_SCHEMAS);
