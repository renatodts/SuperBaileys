import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A conversion that failed, timed out or whose output is empty (422 `unsupported_audio`). */
export class ConversionError extends Error {
  constructor(readonly reason: 'failed' | 'timeout' | 'missing') {
    super(`ffmpeg ${reason}`);
  }
}

/** Every conversion slot is taken (503 `busy`, criterion 26). */
export class ConverterBusyError extends Error {
  constructor() {
    super('ffmpeg busy');
  }
}

export interface Converted {
  data: Buffer;
  /** Duration of the output, from ffmpeg's final progress line, when it printed one. */
  seconds?: number;
}

export interface AudioConverter {
  /** Any audio to OGG/Opus mono 48 kHz, for a voice note (criterion 19). */
  toVoiceNote(input: Buffer): Promise<Converted>;
  /** Any audio to AAC in MP4, for a browser that cannot play Ogg (criterion 25). */
  toMp4(input: Buffer): Promise<Converted>;
}

export interface FfmpegOptions {
  timeoutMs: number;
  concurrency: number;
  /** Defaults to `ffmpeg` on the PATH (installed in the api image, AD-021). */
  binary?: string;
}

const lastTime = (stderr: string): number | undefined => {
  const all = [...stderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
  const m = all.at(-1);
  if (!m) return undefined;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
};

/**
 * ffmpeg on temporary files (an mp4 cannot always be read from a pipe), killed after
 * `timeoutMs`, at most `concurrency` at once in the process (AD-021, criterion 26).
 */
export function createFfmpeg(options: FfmpegOptions): AudioConverter {
  let running = 0;
  const run = async (input: Buffer, outName: string, args: string[]): Promise<Converted> => {
    if (running >= options.concurrency) throw new ConverterBusyError();
    running++;
    let dir: string | undefined;
    try {
      dir = await mkdtemp(join(tmpdir(), 'sb-ffmpeg-'));
      const inPath = join(dir, 'in');
      const outPath = join(dir, outName);
      await writeFile(inPath, input);
      const stderr = await new Promise<string>((resolve, reject) => {
        const child = spawn(
          options.binary ?? 'ffmpeg',
          ['-hide_banner', '-nostdin', '-y', '-i', inPath, ...args, outPath],
          { stdio: ['ignore', 'ignore', 'pipe'] },
        );
        let err = '';
        child.stderr.on('data', (d: Buffer) => {
          err = (err + d.toString()).slice(-8192);
        });
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new ConversionError('timeout'));
        }, options.timeoutMs);
        child.on('error', () => {
          clearTimeout(timer);
          reject(new ConversionError('missing'));
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          if (code === 0) resolve(err);
          else reject(new ConversionError('failed'));
        });
      });
      const data = await readFile(outPath).catch(() => Buffer.alloc(0));
      if (data.length === 0) throw new ConversionError('failed');
      const seconds = lastTime(stderr);
      return seconds !== undefined ? { data, seconds } : { data };
    } finally {
      running--;
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  };
  return {
    toVoiceNote: (input) =>
      run(input, 'out.ogg', [
        '-vn',
        // Ogg granule positions follow the packets' timestamps; a recording whose timestamps jitter
        // (Chrome's MediaRecorder rounds them to the millisecond) could put the first page's granule
        // below its own sample count, an invalid Opus stream that WhatsApp on iPhone refuses to play.
        // Renumber the timestamps from the decoded samples so the stream always starts at zero
        // (a real gap in the input is dropped, not kept as silence; MediaRecorder does not make any).
        '-af',
        'asetpts=N/SR/TB',
        '-map_metadata',
        '-1',
        '-ac',
        '1',
        '-ar',
        '48000',
        '-c:a',
        'libopus',
        '-b:a',
        '32k',
        // 20 ms frames, pinned so a libopus default change cannot move the granules (15-voice-ogg)
        '-frame_duration',
        '20',
        '-f',
        'ogg',
      ]),
    toMp4: (input) =>
      run(input, 'out.m4a', [
        '-vn',
        '-c:a',
        'aac',
        '-b:a',
        '64k',
        '-movflags',
        '+faststart',
        '-f',
        'mp4',
      ]),
  };
}
