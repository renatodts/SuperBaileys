import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../src/index.js';

const env = {
  DATABASE_URL: 'postgres://superbaileys_app:s3cretAppPw@db:5432/x',
  DATABASE_OWNER_URL: 'postgres://owner:ownerPw99@db:5432/x',
  REDIS_URL: 'redis://:redisPw77@redis:6379',
  APP_SECRET: 'an-app-secret-of-sufficient-length-123',
  APP_DB_PASSWORD: 's3cretAppPw',
  S3_SECRET_KEY: 'theS3secret',
  SUPERADMIN_PASSWORD: 'superAdminPw123',
};

describe('redactSecrets (criterion 23)', () => {
  it('replaces the password of a connection URL', () => {
    const out = redactSecrets(
      'password authentication failed for postgres://superbaileys_app:s3cretAppPw@db:5432/x',
      env,
    );
    expect(out).toBe(
      'password authentication failed for postgres://superbaileys_app:[redacted]@db:5432/x',
    );
  });

  it('replaces every configured secret wherever it appears', () => {
    const text = `a ${env.APP_SECRET} b ${env.S3_SECRET_KEY} c ${env.SUPERADMIN_PASSWORD} d ownerPw99 e redisPw77`;
    const out = redactSecrets(text, env);
    for (const secret of [
      'an-app-secret',
      'theS3secret',
      'superAdminPw123',
      'ownerPw99',
      'redisPw77',
    ]) {
      expect(out).not.toContain(secret);
    }
    expect(out.match(/\[redacted\]/g)).toHaveLength(5);
  });

  it('redacts a URL password that is not in the environment', () => {
    expect(redactSecrets('connect redis://:other@host:1 failed', {})).toBe(
      'connect redis://:[redacted]@host:1 failed',
    );
  });

  it('leaves a message with no secret unchanged', () => {
    expect(redactSecrets('connection refused 127.0.0.1:5432', env)).toBe(
      'connection refused 127.0.0.1:5432',
    );
  });
});
