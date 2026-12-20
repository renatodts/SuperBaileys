import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogger } from '../src/index.js';

function capture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(chunk.toString());
      cb();
    },
  });
  return { lines, stream };
}

const saved = process.env.DATABASE_OWNER_URL;
afterEach(() => {
  process.env.DATABASE_OWNER_URL = saved;
});

describe('createLogger redaction (criterion 24)', () => {
  it('redacts secrets inside logged errors and messages', () => {
    process.env.DATABASE_OWNER_URL = 'postgres://owner:ownerSecret42@db/x';
    const { lines, stream } = capture();
    const logger = createLogger('t', 'info', stream);
    logger.fatal(
      { err: new Error('could not connect to postgres://owner:ownerSecret42@db/x') },
      'boot failed',
    );
    logger.info('dsn is postgres://owner:ownerSecret42@db/x');
    logger.info({ password: 'plainPassword1' }, 'user');
    const out = lines.join('');
    expect(out).not.toContain('ownerSecret42');
    expect(out).not.toContain('plainPassword1');
    expect(out).toContain('postgres://owner:[redacted]@db/x');
  });
});
