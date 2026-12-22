import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A conversion that failed, timed out or whose output is empty (422 `unsupported_audio`, `_video` or `_sticker`). */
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

/** A video ready for WhatsApp, with the small JPEG it travels with. */
export interface ConvertedVideo {
  data: Buffer;
  thumb?: Buffer;
}

export interface MediaConverter {
  /** Any audio to OGG/Opus mono 48 kHz, for a voice note (criterion 19). */
  toVoiceNote(input: Buffer): Promise<Converted>;
  /** Any audio to AAC in MP4, for a browser that cannot play Ogg (criterion 25). */
  toMp4(input: Buffer): Promise<Converted>;
  /** Any video to MP4 with H.264 and AAC (59-inbox-media-v2 criterion 7). */
  toVideo(input: Buffer): Promise<ConvertedVideo>;
  /** A jpeg, png or webp to a 512x512 webp (59-inbox-media-v2 criterion 8). */
  toSticker(input: Buffer): Promise<Converted>;
}

export interface FfmpegOptions {
  timeoutMs: number;
  concurrency: number;
  /** Defaults to `ffmpeg` on the PATH (installed in the api image, AD-021). */
  binary?: string;
  /** Defaults to `ffprobe`, installed with ffmpeg. */
  probeBinary?: string;
  /** How long a video or a sticker waits for its place; 20 s. */
  waitMs?: number;
}

const lastTime = (stderr: string): number | undefined => {
  const all = [...stderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
  const m = all.at(-1);
  if (!m) return undefined;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
};

/** Places for conversions: `max` at once, `maxWaiting` more for up to `waitMs`, the rest are refused. */
class Slots {
  private running = 0;
  private readonly waiting: { start: () => void }[] = [];

  constructor(
    private readonly max: number,
    private readonly maxWaiting = 0,
    private readonly waitMs = 0,
  ) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running < this.max) this.running++;
    else await this.wait();
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      // the place goes straight to the next one, so `running` stays as it is
      if (next) next.start();
      else this.running--;
    }
  }

  private wait(): Promise<void> {
    if (this.waiting.length >= this.maxWaiting) return Promise.reject(new ConverterBusyError());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.splice(this.waiting.indexOf(entry), 1);
        reject(new ConverterBusyError());
      }, this.waitMs);
      const entry = {
        start: () => {
          clearTimeout(timer);
          resolve();
        },
      };
      this.waiting.push(entry);
    });
  }
}

/** Longest side of a video that had to be converted. */
const VIDEO_MAX_SIDE = 1280;
/** Videos may take this many times `timeoutMs`. */
const VIDEO_TIMEOUT_FACTOR = 3;
const STICKER_SIDE = 512;
/** WhatsApp's limits for a still and an animated sticker. */
export const STICKER_MAX_BYTES = 100 * 1024;
export const ANIMATED_STICKER_MAX_BYTES = 500 * 1024;
const PICTURE_MAX_PIXELS = 50_000_000;
const DEFAULT_WAIT_MS = 20_000;
const MAX_WAITING = 4;

/**
 * An uploaded file may be a playlist that points at local files or addresses: only real containers
 * are read, and only from disk (59-inbox-media-v2 criterion 9).
 */
const only = (formats: string) => ['-protocol_whitelist', 'file', '-format_whitelist', formats];
const VIDEO_INPUT = only('mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpegts,mpeg');
const PICTURE_INPUT = [
  ...only('png_pipe,jpeg_pipe,webp_pipe'),
  '-max_pixels',
  String(PICTURE_MAX_PIXELS),
];

/** Decoding and filters, beside the encoder's own limit: the api shares the machine. */
const TWO_THREADS = ['-filter_threads', '2', '-threads', '2'];

interface Probe {
  format?: { format_name?: string };
  streams?: { codec_type?: string; codec_name?: string; pix_fmt?: string }[];
}

/** Whether the chunks of a webp fill the file and one of them is a picture, not only a header. */
function hasPicture(b: Buffer): boolean {
  if (b.readUInt32LE(4) + 8 > b.length) return false;
  let found = false;
  let at = 12;
  while (at + 8 <= b.length) {
    const name = b.toString('latin1', at, at + 4);
    const size = b.readUInt32LE(at + 4);
    if (at + 8 + size > b.length) return false;
    if (size > 0 && ['VP8 ', 'VP8L', 'ANMF'].includes(name)) found = true;
    at += 8 + size + (size % 2);
  }
  return found;
}

/** Whether a webp is already a sticker WhatsApp takes, so it goes as it is (criterion 8). */
export function isReadySticker(b: Buffer): boolean {
  if (b.length < 30 || b.toString('latin1', 0, 4) !== 'RIFF') return false;
  if (b.toString('latin1', 8, 12) !== 'WEBP' || !hasPicture(b)) return false;
  const chunk = b.toString('latin1', 12, 16);
  let width = 0;
  let height = 0;
  let animated = false;
  if (chunk === 'VP8X') {
    width = b.readUIntLE(24, 3) + 1;
    height = b.readUIntLE(27, 3) + 1;
    animated = ((b[20] ?? 0) & 2) !== 0;
  } else if (chunk === 'VP8 ') {
    width = b.readUInt16LE(26) & 0x3fff;
    height = b.readUInt16LE(28) & 0x3fff;
  } else if (chunk === 'VP8L') {
    const bits = b.readUInt32LE(21);
    width = (bits & 0x3fff) + 1;
    height = ((bits >>> 14) & 0x3fff) + 1;
  }
  return (
    width === STICKER_SIDE &&
    height === STICKER_SIDE &&
    b.length <= (animated ? ANIMATED_STICKER_MAX_BYTES : STICKER_MAX_BYTES)
  );
}

/**
 * ffmpeg on temporary files (an mp4 cannot always be read from a pipe), killed after
 * `timeoutMs`, at most `concurrency` audios at once in the process (AD-021, criterion 26). Videos
 * and stickers have one place each of their own, so they never take a voice note's (AD-077).
 */
export function createFfmpeg(options: FfmpegOptions): MediaConverter {
  const waitMs = options.waitMs ?? DEFAULT_WAIT_MS;
  const audio = new Slots(options.concurrency);
  const video = new Slots(1, MAX_WAITING, waitMs);
  const sticker = new Slots(1, MAX_WAITING, waitMs);

  /** Runs a program until `deadline`; resolves with what it wrote to stdout and stderr. */
  const exec = (binary: string, args: string[], deadline: number) =>
    new Promise<{ out: string; err: string }>((resolve, reject) => {
      const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      child.stdout.on('data', (d: Buffer) => {
        out = (out + d.toString()).slice(-65_536);
      });
      child.stderr.on('data', (d: Buffer) => {
        err = (err + d.toString()).slice(-8192);
      });
      const timer = setTimeout(
        () => {
          child.kill('SIGKILL');
          reject(new ConversionError('timeout'));
        },
        Math.max(1, deadline - Date.now()),
      );
      child.on('error', () => {
        clearTimeout(timer);
        reject(new ConversionError('missing'));
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve({ out, err });
        else reject(new ConversionError('failed'));
      });
    });

  /** The input on disk, and a way to run ffmpeg from it to a file read back into memory. */
  const withInput = async <T>(
    input: Buffer,
    timeoutMs: number,
    fn: (io: {
      inPath: string;
      deadline: number;
      convert: (before: string[], after: string[], outName: string) => Promise<Converted>;
    }) => Promise<T>,
  ): Promise<T> => {
    const deadline = Date.now() + timeoutMs;
    let dir: string | undefined;
    try {
      dir = await mkdtemp(join(tmpdir(), 'sb-ffmpeg-'));
      const inPath = join(dir, 'in');
      await writeFile(inPath, input);
      const at = dir;
      return await fn({
        inPath,
        deadline,
        convert: async (before, after, outName) => {
          const outPath = join(at, outName);
          const { err } = await exec(
            options.binary ?? 'ffmpeg',
            ['-hide_banner', '-nostdin', '-y', ...before, '-i', inPath, ...after, outPath],
            deadline,
          );
          const data = await readFile(outPath).catch(() => Buffer.alloc(0));
          if (data.length === 0) throw new ConversionError('failed');
          const seconds = lastTime(err);
          return seconds !== undefined ? { data, seconds } : { data };
        },
      });
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  };
  const run = (input: Buffer, outName: string, args: string[]): Promise<Converted> =>
    audio.run(() =>
      withInput(input, options.timeoutMs, ({ convert }) => convert([], args, outName)),
    );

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
    toVideo: (input) =>
      video.run(() =>
        withInput(
          input,
          options.timeoutMs * VIDEO_TIMEOUT_FACTOR,
          async ({ inPath, deadline, convert }) => {
            const { out } = await exec(
              options.probeBinary ?? 'ffprobe',
              [
                '-v',
                'error',
                ...VIDEO_INPUT,
                '-show_entries',
                'format=format_name:stream=codec_type,codec_name,pix_fmt',
                '-of',
                'json',
                inPath,
              ],
              deadline,
            );
            const probe = JSON.parse(out) as Probe;
            const streams = probe.streams ?? [];
            const picture = streams.find((x) => x.codec_type === 'video');
            const sound = streams.find((x) => x.codec_type === 'audio');
            if (!picture) throw new ConversionError('failed');
            // AVI and MPEG streams do not keep the order frames are shown in the way mp4 needs
            const fits =
              /mp4|matroska/.test(probe.format?.format_name ?? '') &&
              picture.codec_name === 'h264' &&
              /^yuvj?420p$/.test(picture.pix_fmt ?? '') &&
              (!sound || sound.codec_name === 'aac');
            const { data } = await convert(
              [...TWO_THREADS, ...VIDEO_INPUT],
              [
                '-map',
                '0:v:0',
                '-map',
                '0:a:0?',
                '-sn',
                '-dn',
                '-map_metadata',
                '-1',
                ...(fits
                  ? ['-c', 'copy']
                  : [
                      '-vf',
                      // the longer side down to the limit, both even, as H.264 needs
                      `scale=w='if(gte(iw,ih),min(${VIDEO_MAX_SIDE},iw),-2)':h='if(gte(iw,ih),-2,min(${VIDEO_MAX_SIDE},ih))',scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p`,
                      '-c:v',
                      'libx264',
                      '-preset',
                      'veryfast',
                      '-crf',
                      '26',
                      '-maxrate',
                      '3M',
                      '-bufsize',
                      '6M',
                      '-threads',
                      '2',
                      '-c:a',
                      'aac',
                      '-ac',
                      '2',
                      '-b:a',
                      '96k',
                    ]),
                '-movflags',
                '+faststart',
                '-f',
                'mp4',
              ],
              'out.mp4',
            );
            // without a thumbnail the video still goes, only without the preview
            const thumb = await convert(
              [...TWO_THREADS, ...VIDEO_INPUT],
              [
                '-map',
                '0:v:0',
                '-frames:v',
                '1',
                '-vf',
                "scale=w='if(gte(iw,ih),100,-2)':h='if(gte(iw,ih),-2,100)'",
                '-q:v',
                '6',
                '-f',
                'mjpeg',
              ],
              'thumb.jpg',
            ).catch(() => null);
            return thumb ? { data, thumb: thumb.data } : { data };
          },
        ),
      ),
    toSticker: async (input) => {
      if (isReadySticker(input)) return { data: input };
      return sticker.run(() =>
        withInput(input, options.timeoutMs, async ({ convert }) => {
          for (const quality of ['80', '50', '20']) {
            const { data } = await convert(
              [...TWO_THREADS, ...PICTURE_INPUT],
              [
                '-vf',
                `scale=${STICKER_SIDE}:${STICKER_SIDE}:force_original_aspect_ratio=decrease,format=rgba,pad=${STICKER_SIDE}:${STICKER_SIDE}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,
                '-frames:v',
                '1',
                '-map_metadata',
                '-1',
                '-c:v',
                'libwebp',
                '-quality',
                quality,
                '-f',
                'webp',
              ],
              'out.webp',
            );
            if (data.length <= STICKER_MAX_BYTES) return { data };
          }
          throw new ConversionError('failed');
        }),
      );
    },
  };
}
