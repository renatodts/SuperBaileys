import { z } from 'zod';

/**
 * Values shipped in `.env.example`. A production process refuses to start with any of them
 * (see `loadConfig`). Keep in sync with `.env.example`; a test checks it.
 */
export const EXAMPLE_SECRETS = {
  APP_SECRET: 'example-app-secret-change-me-0000000000',
  APP_DB_PASSWORD: 'exampleappdbpassword',
  POSTGRES_PASSWORD: 'examplepgpassword',
  REDIS_PASSWORD: 'exampleredispassword',
  S3_SECRET_KEY: 'examples3secretkey',
} as const;

const url = (protocols: string[]) =>
  z.string().refine(
    (value) => {
      try {
        return protocols.includes(new URL(value).protocol);
      } catch {
        return false;
      }
    },
    `must be a ${protocols.join(' or ')} URL`,
  );

export const baseSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  APP_SECRET: z.string().min(1),
  REDIS_URL: url(['redis:', 'rediss:']),
});

export const databaseSchema = z.object({
  DATABASE_URL: url(['postgres:', 'postgresql:']),
});

/** Any S3-compatible store (AD-004). */
export const s3Schema = z.object({
  S3_ENDPOINT: url(['http:', 'https:']),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().min(3),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
});

const storeSchema = z.object({
  /** Which stores this install talks to: a `test` one only to test stores (69-store-products, AD-088). */
  STORE_MODE: z.enum(['production', 'test']).default('production'),
  /** Hosts of simulated stores, reached inside the network and by http. Only with STORE_MODE=test. */
  STORE_SIM_HOSTS: z.string().max(2000).default(''),
});

/** Received files above this are not downloaded (04-inbox-media criterion 4). */
const mediaMaxMb = z.coerce.number().int().positive().max(2048).default(64);

export const apiSchema = baseSchema.extend({
  ...databaseSchema.shape,
  PORT: z.coerce.number().int().positive().default(3001),
  DATABASE_OWNER_URL: url(['postgres:', 'postgresql:']),
  APP_DB_PASSWORD: z.string().regex(/^[A-Za-z0-9]+$/, 'must be letters and digits only'),
  SUPERADMIN_EMAIL: z.string().optional(),
  SUPERADMIN_PASSWORD: z.string().optional(),
  ...s3Schema.shape,
  MIGRATIONS_DIR: z.string().optional(),
  /** ffmpeg conversions of audio (04-inbox-media criterion 26, AD-021). */
  FFMPEG_TIMEOUT_MS: z.coerce.number().int().min(1000).default(30_000),
  FFMPEG_CONCURRENCY: z.coerce.number().int().positive().max(16).default(2),
  /** Hostnames AI connections may reach on the internal network, e.g. `litellm,ollama` (AD-034). */
  AI_PRIVATE_HOSTS: z.string().max(2000).default(''),
  /** How long one AI provider call may take (13-ai-agents). */
  AI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300_000).default(60_000),
  /**
   * The host agencies point their own domains at (52-agency-domains, AD-067), served by the TLS
   * edge. Empty = workspaces cannot register domains in the panel.
   */
  CUSTOM_DOMAIN_TARGET: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^$|^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/)
    .default(''),
  ...storeSchema.shape,
});

export const workerSchema = baseSchema.extend({
  ...databaseSchema.shape,
  PORT: z.coerce.number().int().positive().default(3002),
  WA_MEDIA_MAX_MB: mediaMaxMb,
  /**
   * The `transcribe` job reads stored audio (27-audio-transcription door 5). Optional, so a worker
   * deployed before its S3 variables still boots; without them transcriptions fail visibly.
   */
  ...s3Schema.partial().shape,
  /** Same meaning and defaults as the api's: the `bot-ai` job calls the providers (16-ai-step). */
  AI_PRIVATE_HOSTS: z.string().max(2000).default(''),
  AI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300_000).default(60_000),
  /** The same values as the api's: this process sends the won deals (70-store-sale-link). */
  ...storeSchema.shape,
});

export const gatewaySchema = baseSchema.extend({
  ...databaseSchema.shape,
  PORT: z.coerce.number().int().positive().default(3003),
  /** Messages per minute per number (AD-011). It protects numbers against bans: do not raise it. */
  WA_SEND_PER_MINUTE: z.coerce.number().int().positive().max(60).default(20),
  WA_RECONCILE_MS: z.coerce.number().int().min(1000).default(10_000),
  ...s3Schema.shape,
  WA_MEDIA_MAX_MB: mediaMaxMb,
  /** History sync (26-history-sync, AD-045). They protect numbers against bans: do not loosen them. */
  WA_HISTORY_PER_CHAT: z.coerce.number().int().min(1).max(200).default(30),
  WA_HISTORY_INTERVAL_S: z.coerce.number().int().min(5).max(3600).default(15),
  WA_HISTORY_PER_HOUR: z.coerce.number().int().min(2).max(120).default(40),
  WA_HISTORY_TIMEOUT_S: z.coerce.number().int().min(10).max(600).default(45),
  /** Fetches running at once in one gateway process (04-inbox-media criterion 2). */
  WA_MEDIA_CONCURRENCY: z.coerce.number().int().positive().max(16).default(2),
  /** Names this gateway in locks and status events; defaults to the host name. */
  GATEWAY_ID: z
    .string()
    .regex(/^[A-Za-z0-9._-]+$/)
    .optional(),
});

/** The `wa` operator CLI (02-baileys-gateway): owner connection and Redis only. */
export const waCliSchema = baseSchema.extend({
  DATABASE_OWNER_URL: url(['postgres:', 'postgresql:']),
});

/** `accounts workspace erase` also deletes the workspace's files; nothing else there needs storage. */
export const accountsCliSchema = waCliSchema.extend(s3Schema.partial().shape);

export type ApiConfig = z.infer<typeof apiSchema>;
export type WorkerConfig = z.infer<typeof workerSchema>;
export type GatewayConfig = z.infer<typeof gatewaySchema>;

export class ConfigError extends Error {
  constructor(public readonly variables: string[]) {
    super(`Invalid configuration: ${variables.join(', ')}`);
    this.name = 'ConfigError';
  }
}

function urlPassword(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const password = new URL(value).password;
    return password ? decodeURIComponent(password) : undefined;
  } catch {
    return undefined;
  }
}

/** Names of production secrets that are missing, example values, or too weak. */
function unsafeProductionSecrets(env: Record<string, unknown>): string[] {
  const bad: string[] = [];
  const secret = env.APP_SECRET;
  if (typeof secret !== 'string' || secret.length < 32 || secret === EXAMPLE_SECRETS.APP_SECRET) {
    bad.push('APP_SECRET');
  }
  const redis = urlPassword(env.REDIS_URL);
  if (!redis || redis === EXAMPLE_SECRETS.REDIS_PASSWORD) bad.push('REDIS_URL');
  return bad;
}

/**
 * Validates `env` against `schema`. Throws a ConfigError that lists the offending variable
 * names only, never their values. In production, also refuses example or weak secrets.
 */
export function loadConfig<S extends z.ZodObject>(
  schema: S,
  env: Record<string, string | undefined> = process.env,
): z.infer<S> {
  const result = schema.safeParse(env);
  const invalid = new Set<string>();
  if (!result.success) {
    for (const issue of result.error.issues) invalid.add(String(issue.path[0] ?? 'unknown'));
  }
  if ((env.NODE_ENV ?? 'development') === 'production') {
    for (const name of unsafeProductionSecrets(env)) invalid.add(name);
    const shape = schema.shape as Record<string, unknown>;
    for (const key of ['APP_DB_PASSWORD', 'S3_SECRET_KEY'] as const) {
      if (!(key in shape)) continue;
      const value = env[key];
      // an optional secret may be absent; when given it must not be the example
      if (value === undefined && (shape[key] as z.ZodType).safeParse(undefined).success) continue;
      if (!value || value === EXAMPLE_SECRETS[key]) invalid.add(key);
    }
    if ('DATABASE_OWNER_URL' in shape) {
      const owner = urlPassword(env.DATABASE_OWNER_URL);
      if (!owner || owner === EXAMPLE_SECRETS.POSTGRES_PASSWORD) invalid.add('DATABASE_OWNER_URL');
    }
    if (env.POSTGRES_PASSWORD === EXAMPLE_SECRETS.POSTGRES_PASSWORD)
      invalid.add('POSTGRES_PASSWORD');
  }
  // simulated stores open the internal network to an address typed in the panel (AD-088)
  if ('STORE_SIM_HOSTS' in schema.shape && env.STORE_SIM_HOSTS?.trim() && env.STORE_MODE !== 'test')
    invalid.add('STORE_SIM_HOSTS');
  if (invalid.size > 0 || !result.success) throw new ConfigError([...invalid].sort());
  return result.data;
}
