import type { FastifyError, FastifyInstance } from 'fastify';
import { hasZodFastifySchemaValidationErrors, isResponseSerializationError } from 'fastify-type-provider-zod';
import { z } from 'zod';

/**
 * Every error response has the same shape:
 *   { "error": { "code": "VALIDATION_ERROR", "message": "...", "requestId": "...", "details": [...] } }
 * 5xx responses never expose internal messages. The details go to the logs with the request id.
 */
export const ErrorResponseSchema = z
  .object({
    error: z.object({
      code: z.string(),
      message: z.string(),
      requestId: z.string(),
      details: z.unknown().optional(),
    }),
  })
  .meta({ id: 'ErrorResponse' });

export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;

/** A known, client-facing error raised by services. */
export class AppError extends Error {
  override readonly name = 'AppError';
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly headers?: Readonly<Record<string, string>>,
  ) {
    super(message);
  }
}

function body(code: string, message: string, requestId: string, details?: unknown): ErrorResponse {
  return { error: { code, message, requestId, ...(details === undefined ? {} : { details }) } };
}

export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | AppError | Error, request, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      const details = err.validation.map((issue) => ({
        path: issue.instancePath || '/',
        message: issue.message ?? 'Invalid value',
      }));
      return reply.code(400).send(body('VALIDATION_ERROR', 'Request validation failed', request.id, details));
    }

    if (err instanceof AppError) {
      if (err.headers) void reply.headers(err.headers);
      return reply.code(err.statusCode).send(body(err.code, err.message, request.id, err.details));
    }

    if (isResponseSerializationError(err)) {
      request.log.error({ err }, 'response did not match its schema');
      return reply.code(500).send(body('INTERNAL_ERROR', 'Internal server error', request.id));
    }

    const statusCode = 'statusCode' in err && typeof err.statusCode === 'number' ? err.statusCode : 500;
    if (statusCode >= 400 && statusCode < 500) {
      // Framework-level client errors: malformed JSON, payload too large, unsupported media type.
      const code = 'code' in err && typeof err.code === 'string' ? err.code : 'BAD_REQUEST';
      return reply.code(statusCode).send(body(code, err.message, request.id));
    }

    request.log.error({ err }, 'unhandled error');
    return reply.code(500).send(body('INTERNAL_ERROR', 'Internal server error', request.id));
  });

  app.setNotFoundHandler((request, reply) => {
    return reply
      .code(404)
      .send(body('NOT_FOUND', `Route ${request.method} ${request.url} not found`, request.id));
  });
}
