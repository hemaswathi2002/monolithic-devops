import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { AuthHooks } from '../../shared/auth/hooks.js';
import type { DbPool } from '../../shared/db/pool.js';
import type { Logger } from '../../shared/logger.js';
import { PaymentRepository } from './payment.repository.js';
import { paymentRoutes, webhookRoutes } from './payment.routes.js';
import { PaymentService, type PaymentPublicApi, type WebhookDeliverer } from './payment.service.js';

/** Public surface of the payment-sim module. */
export type { PaymentPublicApi, PaymentDto, PaymentResult, PaymentResultHandler, PaymentOutcome, WebhookDeliverer } from './payment.service.js';
export { PaymentSchema, signPayload, verifySignature, SIGNATURE_HEADER } from './payment.service.js';

export interface PaymentModule {
  routes: FastifyPluginAsyncZod;
  api: PaymentPublicApi;
  service: PaymentService;
}

export function createPaymentModule(deps: {
  db: DbPool;
  auth: AuthHooks;
  logger: Logger;
  webhookSecret: string;
  deliverWebhook: WebhookDeliverer;
}): PaymentModule {
  const service = new PaymentService({
    db: deps.db,
    repo: new PaymentRepository(deps.db),
    webhookSecret: deps.webhookSecret,
    deliverWebhook: deps.deliverWebhook,
    logger: deps.logger,
  });
  return {
    routes: async (app) => {
      await app.register(paymentRoutes, { service, auth: deps.auth });
      await app.register(webhookRoutes, { service });
    },
    api: service,
    service,
  };
}
