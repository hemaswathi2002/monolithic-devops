import type { DbPool } from '../../shared/db/pool.js';
import type { Logger } from '../../shared/logger.js';
import { InventoryRepository } from './inventory.repository.js';
import { InventoryService, type InventoryPublicApi } from './inventory.service.js';

/** Public surface of the inventory module. It has no routes of its own: the admin module exposes stock management. */
export type { InventoryPublicApi, ReserveItem, StockDto, CommitResult } from './inventory.service.js';
export { InventoryService } from './inventory.service.js';

export interface InventoryModule {
  api: InventoryPublicApi;
  /** Full service (admin operations, sweeper), for the admin module and the background job. */
  service: InventoryService;
}

export function createInventoryModule(deps: { db: DbPool; logger: Logger }): InventoryModule {
  const service = new InventoryService(deps.db, new InventoryRepository(deps.db), deps.logger);
  return { api: service, service };
}
