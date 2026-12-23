import { z } from 'zod';

/**
 * All runtime configuration comes from environment variables, validated at startup.
 * The process refuses to start with a bad configuration (fail fast). It never logs values,
 * because some of them are secrets.
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),

  REDIS_URL: z.url({ protocol: /^rediss?$/ }),

  /** HMAC key for access JWTs. Generate with: openssl rand -base64 48 */
  JWT_ACCESS_SECRET: z.string().min(32, 'must be at least 32 characters'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3_600).default(900), // 15 minutes
  REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().min(3_600).max(2_592_000).default(604_800), // 7 days

  /**
   * Secure cookies need HTTPS. Default: on in production, off for http://localhost.
   * Set COOKIE_SECURE=true explicitly when running a non-production env behind HTTPS.
   */
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === 'true')),

  /** HMAC key shared with the (simulated) payment provider to sign webhooks. Generate with: openssl rand -base64 48 */
  PAYMENT_WEBHOOK_SECRET: z.string().min(32, 'must be at least 32 characters'),
  /** How long checkout holds stock for payment. */
  RESERVATION_TTL_SECONDS: z.coerce.number().int().min(5).max(86_400).default(600),
  /** Days after delivery during which a return can be requested. */
  RETURN_WINDOW_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  /** Run background jobs (reservation expiry, outbox dispatch) inside the API process. */
  JOBS_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),

  /** Sign-ups allowed per client IP per hour. */
  REGISTER_MAX_PER_IP_PER_HOUR: z.coerce.number().int().min(1).max(100_000).default(20),

  /** Development seed accounts (see seed/identity.ts). Passwords are never hardcoded. */
  SEED_ADMIN_EMAIL: z.string().optional(),
  SEED_ADMIN_PASSWORD: z.string().optional(),
  SEED_CUSTOMER_EMAIL: z.string().optional(),
  SEED_CUSTOMER_PASSWORD: z.string().optional(),

  /** Comma-separated list of allowed browser origins. */
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:5173')
    .transform((value) =>
      value
        .split(',')
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0),
    ),
});

export type Env = z.infer<typeof EnvSchema>;

export class InvalidEnvError extends Error {
  override readonly name = 'InvalidEnvError';
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = EnvSchema.safeParse(source);
  if (!result.success) {
    // prettifyError reports paths and messages only, never the rejected values.
    throw new InvalidEnvError(`Invalid environment configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
