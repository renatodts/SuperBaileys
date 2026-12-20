const SECRET_KEYS = [
  'APP_SECRET',
  'APP_DB_PASSWORD',
  'POSTGRES_PASSWORD',
  'REDIS_PASSWORD',
  'S3_SECRET_KEY',
  'S3_ACCESS_KEY',
  'SUPERADMIN_PASSWORD',
] as const;
const URL_KEYS = ['DATABASE_URL', 'DATABASE_OWNER_URL', 'REDIS_URL'] as const;

const REDACTED = '[redacted]';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Every secret value present in `env`: plain secrets and the passwords inside URLs. */
export function secretValues(env: Record<string, string | undefined> = process.env): string[] {
  const values = new Set<string>();
  for (const key of SECRET_KEYS) {
    const value = env[key];
    if (value && value.length >= 4) values.add(value);
  }
  for (const key of URL_KEYS) {
    const value = env[key];
    if (!value) continue;
    try {
      const password = new URL(value).password;
      if (password) {
        values.add(password);
        values.add(decodeURIComponent(password));
      }
    } catch {
      // Not a URL: nothing to extract.
    }
  }
  return [...values].sort((a, b) => b.length - a.length);
}

/**
 * Replaces every configured secret, and the password of any URL with credentials, with
 * `[redacted]`. Used on every error message before it is logged.
 */
export function redactSecrets(
  text: string,
  env: Record<string, string | undefined> = process.env,
): string {
  let out = text;
  for (const value of secretValues(env)) {
    out = out.replace(new RegExp(escapeRegExp(value), 'g'), REDACTED);
  }
  // Any URL with userinfo, even one not in env.
  return out.replace(/([a-z][a-z0-9+.-]*:\/\/[^:/@\s]*:)([^@\s]+)(@)/gi, `$1${REDACTED}$3`);
}
