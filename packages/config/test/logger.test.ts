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

describe('createLogger redaction (criterion 23)', () => {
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

  it('never logs message text, notes, tokens or cookies (03-inbox criterion 24)', () => {
    const { lines, stream } = capture();
    const logger = createLogger('t', 'info', stream);
    logger.info(
      {
        text: 'segredo do cliente',
        caption: 'legenda privada',
        note: 'nota interna',
        token: 'tok-abc-123',
        headers: { cookie: 'sb_session=abc' },
        body: { text: 'x', password: 'y' },
        event: { text: 'aninhado' },
        conversationId: 'c-1',
      },
      'processed',
    );
    const out = lines.join('');
    for (const secret of [
      'segredo',
      'legenda',
      'nota interna',
      'tok-abc',
      'sb_session',
      'aninhado',
    ]) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain('c-1');
  });
});
