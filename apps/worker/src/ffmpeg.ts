import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Audio to MP3 for transcription providers that refuse Ogg/Opus (AD-056). The input is a temporary
// file (an MP4 audio cannot always be read from a pipe), the output a pipe (MP3 needs no seeking);
// the process is killed after `timeoutMs`.

export type AudioToMp3 = (input: Buffer) => Promise<Buffer>;

export interface AudioToMp3Options {
  timeoutMs: number;
  /** Defaults to `ffmpeg` on the PATH (installed in the worker image). */
  binary?: string;
}

/** Mono 16 kHz MP3 at 48 kbit/s: speech stays clear and a 10-minute note stays under 4 MB. */
export const MP3_ARGS = ['-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '48k'];

export function createAudioToMp3(options: AudioToMp3Options): AudioToMp3 {
  return async (input) => {
    const dir = await mkdtemp(join(tmpdir(), 'sb-mp3-'));
    try {
      const inPath = join(dir, 'in');
      await writeFile(inPath, input);
      return await new Promise<Buffer>((resolve, reject) => {
        const child = spawn(
          options.binary ?? 'ffmpeg',
          [
            '-hide_banner',
            '-nostdin',
            '-loglevel',
            'error',
            '-i',
            inPath,
            ...MP3_ARGS,
            '-f',
            'mp3',
            'pipe:1',
          ],
          { stdio: ['ignore', 'pipe', 'ignore'] },
        );
        const chunks: Buffer[] = [];
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error('ffmpeg timeout'));
        }, options.timeoutMs);
        child.stdout.on('data', (d: Buffer) => chunks.push(d));
        child.on('error', () => {
          clearTimeout(timer);
          reject(new Error('ffmpeg missing'));
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          const out = Buffer.concat(chunks);
          if (code === 0 && out.length > 0) resolve(out);
          else reject(new Error('ffmpeg failed'));
        });
      });
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}
