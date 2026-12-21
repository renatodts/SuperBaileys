import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAudioToMp3 } from '../src/ffmpeg.js';

// AD-056: a WhatsApp-style Ogg/Opus voice note becomes an MP3 the provider accepts.

function oggOpus(): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 'sb-mp3-test-'));
  const out = join(dir, 'note.ogg');
  const r = spawnSync('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=1',
    '-ac',
    '1',
    '-ar',
    '48000',
    '-c:a',
    'libopus',
    '-b:a',
    '24k',
    '-y',
    out,
  ]);
  if (r.status !== 0) throw new Error('ffmpeg is needed for this test');
  return readFileSync(out);
}

describe('createAudioToMp3 (AD-056)', () => {
  it('turns Ogg/Opus into MP3', async () => {
    const mp3 = await createAudioToMp3({ timeoutMs: 10_000 })(oggOpus());
    // an MP3 starts with an ID3 tag or a frame sync
    const id3 = mp3.subarray(0, 3).toString('latin1') === 'ID3';
    const sync = mp3[0] === 0xff && ((mp3[1] ?? 0) & 0xe0) === 0xe0;
    expect(id3 || sync).toBe(true);
    expect(mp3.length).toBeGreaterThan(1000);
  });

  it('rejects bytes that are not audio, and a missing binary', async () => {
    await expect(createAudioToMp3({ timeoutMs: 10_000 })(Buffer.from('not audio'))).rejects.toThrow(
      'ffmpeg failed',
    );
    await expect(
      createAudioToMp3({ timeoutMs: 10_000, binary: '/nonexistent/ffmpeg' })(Buffer.from('x')),
    ).rejects.toThrow('ffmpeg missing');
  });

  it('leaves no temporary directory behind, on success, failure and timeout', async () => {
    const left = () =>
      readdirSync(tmpdir()).filter((n) => n.startsWith('sb-mp3-') && !n.startsWith('sb-mp3-test-'));
    const before = left().length;
    await createAudioToMp3({ timeoutMs: 10_000 })(oggOpus());
    await createAudioToMp3({ timeoutMs: 10_000 })(Buffer.from('x')).catch(() => undefined);
    await expect(createAudioToMp3({ timeoutMs: 1 })(oggOpus())).rejects.toThrow('ffmpeg timeout');
    // the timeout rejects before the kill settles; cleanup runs once the process closes
    await new Promise((r) => setTimeout(r, 300));
    expect(left().length).toBe(before);
  });
});
