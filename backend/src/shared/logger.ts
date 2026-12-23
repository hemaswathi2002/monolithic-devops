import { pino } from 'pino';
import type { Env } from '../config/env.js';

export type Logger = pino.Logger;

/**
 * One structured JSON logger for the API, the migration CLI and the seed CLI.
 * Credentials are redacted from the start, so auth headers and cookies never reach the logs.
 */
export function createLogger(env: Pick<Env, 'LOG_LEVEL' | 'NODE_ENV'>, name = 'shopsphere-backend'): Logger {
  return pino({
    name,
    level: env.LOG_LEVEL,
    base: { service: name, env: env.NODE_ENV },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
        '*.password',
        '*.passwordHash',
        '*.refreshToken',
      ],
      censor: '[REDACTED]',
    },
  });
}
