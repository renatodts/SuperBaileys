import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { InboxError } from '@superbaileys/db';

// The text of an uploaded PDF (36-knowledge-base criteria 16-18, door 3). PDF.js runs in a child
// process, never in the api: `ulimit -d` caps its memory, array buffers included (a "deflate
// bomb" is stopped there; the heap flag alone does not), it is killed after 20 s, and one runs
// at a time per api process.

export const PDF_MAX_BYTES = 10 * 1024 * 1024;
export const PDF_TIMEOUT_MS = 20_000;
/** RLIMIT_DATA in KB (1 GB): Node 24 needs about 600 MB of it just to start; still stops an 800 MB deflate stream (plan External behavior). */
export const PDF_DATA_LIMIT_KB = 1_048_576;
export const PDF_HEAP_MB = 192;
export const PDF_STDOUT_MAX = 4 * 1024 * 1024;

export interface PdfText {
  pages: string[];
  total: number;
}

export interface PdfOptions {
  timeoutMs?: number;
  /** Tests point it at a script that hangs or crashes. */
  script?: string;
}

const SCRIPT = fileURLToPath(new URL('./pdf-text.mjs', import.meta.url));
let running = 0;

/** Throws `InboxError` 503 `kb_busy` or 422 `pdf_unreadable`; returns the pages' text. */
export async function pdfText(pdf: Buffer, o: PdfOptions = {}): Promise<PdfText> {
  if (running >= 1) throw new InboxError(503, 'kb_busy');
  running++;
  try {
    return await run(pdf, o);
  } finally {
    running--;
  }
}

function run(pdf: Buffer, o: PdfOptions): Promise<PdfText> {
  const script = o.script ?? SCRIPT;
  const node = process.execPath;
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const cmd = `ulimit -d ${PDF_DATA_LIMIT_KB} && exec ${q(node)} --max-old-space-size=${PDF_HEAP_MB} ${q(script)}`;
  return new Promise((resolve, reject) => {
    const unreadable = () => reject(new InboxError(422, 'pdf_unreadable'));
    const child = spawn('/bin/sh', ['-c', cmd], {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', NODE_ENV: 'production' },
    });
    const out: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(
      () =>
        finish(() => {
          child.kill('SIGKILL');
          unreadable();
        }),
      o.timeoutMs ?? PDF_TIMEOUT_MS,
    );
    child.stdout.on('data', (c: Buffer) => {
      size += c.length;
      if (size > PDF_STDOUT_MAX) {
        finish(() => {
          child.kill('SIGKILL');
          unreadable();
        });
        return;
      }
      out.push(c);
    });
    child.on('error', () => finish(unreadable));
    child.on('close', (code) =>
      finish(() => {
        if (code !== 0) return unreadable();
        try {
          const v = JSON.parse(Buffer.concat(out).toString('utf8')) as PdfText;
          if (!Array.isArray(v.pages) || v.pages.some((p) => typeof p !== 'string')) {
            return unreadable();
          }
          resolve({ pages: v.pages, total: Number(v.total) || v.pages.length });
        } catch {
          unreadable();
        }
      }),
    );
    child.stdin.on('error', () => undefined);
    child.stdin.end(pdf);
  });
}
