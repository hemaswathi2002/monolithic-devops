import type { DbPool } from '../../shared/db/pool.js';
import type { Logger } from '../../shared/logger.js';
import { NotificationRepository } from './notification.repository.js';
import { loggingDeliverer, NotificationService, type Deliverer, type NotificationPublicApi } from './notification.service.js';

/** Public surface of the notification module. It has no public routes: the admin module exposes the outbox. */
export type { NotificationPublicApi, OutboxEvent, OutboxItem, Deliverer } from './notification.service.js';
export { OutboxItemSchema, NotificationService } from './notification.service.js';

export interface NotificationModule {
  api: NotificationPublicApi;
  /** Dispatcher and admin operations. */
  service: NotificationService;
}

export function createNotificationModule(deps: { db: DbPool; logger: Logger; deliver?: Deliverer }): NotificationModule {
  const service = new NotificationService(deps.db, new NotificationRepository(deps.db), deps.deliver ?? loggingDeliverer(deps.logger), deps.logger);
  return { api: service, service };
}
