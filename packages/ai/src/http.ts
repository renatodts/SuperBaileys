import type { lookup as dnsLookup } from 'node:dns';
import { type Agent, fetch } from 'undici';
import { createGuardedAgent } from './client.js';
import { assertHostAllowed, bareHost } from './guard.js';

// The call of a flow's "HTTP request" step (51-http-integrations criteria 12-14): one guarded
// request to an address a workspace admin typed. No redirects, no private hosts, a small answer.

export const HTTP_TIMEOUT_MS = 15_000;
export const HTTP_ANSWER_MAX = 256 * 1024;

export type HttpFailure =
  'blocked_url' | 'http_redirect' | 'http_timeout' | 'http_too_large' | 'http_unreachable';

export interface HttpCall {
  method: string;
  url: string;
  headers: readonly { name: string; value: string }[];
  body?: string | undefined;
}

/** What a credential adds to a call, and every text of it an answer must never show. */
export interface HttpAuth {
  name: string;
  value: string;
  mask: readonly string[];
}

export interface HttpAnswer {
  /** A 2xx answer read whole. */
  ok: boolean;
  status?: number;
  /** Why there is no usable answer; absent when the other system answered. */
  code?: HttpFailure;
  /** The body with the credential masked; empty on a failure. */
  text: string;
  durationMs: number;
}

export interface HttpOptions {
  /** Names of `AI_PRIVATE_HOSTS`: refused here, they are the instance's own (criterion 12). */
  privateHosts: readonly string[];
  timeoutMs?: number;
  /** The largest answer read; absent = `HTTP_ANSWER_MAX`. */
  maxBytes?: number;
  /** Tests only: a DNS stub. */
  resolve?: typeof dnsLookup;
  /**
   * Hosts reached whatever their address and scheme: a local fake server in tests, and the
   * simulated stores of a test install (`STORE_SIM_HOSTS`, AD-088).
   */
  testHosts?: readonly string[];
}

const agents = new Map<string, Agent>();
function agentFor(o: HttpOptions): Agent {
  const hosts = o.testHosts ?? [];
  // an empty private list: every private address is refused at connect time
  if (o.resolve) return createGuardedAgent(hosts, o.resolve);
  const key = hosts.join(',');
  let a = agents.get(key);
  if (!a) {
    a = createGuardedAgent(hosts);
    agents.set(key, a);
  }
  return a;
}

/** Shorter texts are not masked, they would hide half the answer; the vault refuses such keys. */
export const HTTP_SECRET_MIN = 4;
const MASKED = '•••';

/** One character of a credential as an answer may write it: itself, or escaped any usual way. */
function charForms(ch: string): string {
  const literal = (s: string) => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
  const anyCase = (hex: string) => hex.replace(/[a-f]/g, (h) => `[${h}${h.toUpperCase()}]`);
  const units = [...Array(ch.length).keys()].map((i) => ch.charCodeAt(i));
  const forms = [
    literal(ch),
    // JSON: "\/", "\"" and "\u00e3"
    ...(/["\\/]/.test(ch) ? [`\\\\${literal(ch)}`] : []),
    units.map((u) => `\\\\u${anyCase(u.toString(16).padStart(4, '0'))}`).join(''),
    // an address or a form
    [...Buffer.from(ch, 'utf8')]
      .map((b) => `%${anyCase(b.toString(16).padStart(2, '0'))}`)
      .join(''),
    ...(ch === ' ' ? ['\\+'] : []),
    // HTML
    `&#0*${ch.codePointAt(0)};`,
    `&#[xX]0*${anyCase((ch.codePointAt(0) ?? 0).toString(16))};`,
    ...({ '&': ['&amp;'], '<': ['&lt;'], '>': ['&gt;'], '"': ['&quot;'], "'": ['&apos;'] }[ch] ??
      []),
  ];
  return `(?:${forms.join('|')})`;
}

/**
 * Replaces every form of the credential an answer may echo (criterion 14). A JSON answer is masked
 * in its decoded texts and written again, so no escape of the raw text can carry the value through.
 */
export function maskSecrets(text: string, mask: readonly string[]): string {
  const forms = [...new Set(mask)]
    .filter((m) => m.length >= HTTP_SECRET_MIN)
    .sort((a, b) => b.length - a.length)
    .map((m) => new RegExp([...m].map(charForms).join(''), 'g'));
  if (forms.length === 0) return text;
  const hide = (s: string) => forms.reduce((out, f) => out.replace(f, MASKED), s);
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return hide(v);
    if (typeof v === 'number') return hide(String(v)) === String(v) ? v : MASKED;
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v !== 'object' || v === null) return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [hide(k), walk(x)]));
  };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return hide(text);
  }
  return JSON.stringify(walk(json));
}

function failureOf(err: unknown): HttpFailure {
  let cause = err as { name?: string; code?: string; cause?: unknown } | undefined;
  for (let i = 0; i < 5 && cause; i++) {
    if (cause.code === 'blocked_url') return 'blocked_url';
    if (cause.name === 'TimeoutError' || cause.name === 'AbortError') return 'http_timeout';
    cause = cause.cause as typeof cause;
  }
  return 'http_unreachable';
}

type Raw =
  { ok: true; status: number; body: Buffer } | { ok: false; code: HttpFailure; status?: number };

/** The guarded request both callers share; never throws for what the other side does. */
async function request(call: HttpCall, headers: Headers, o: HttpOptions): Promise<Raw> {
  try {
    const url = new URL(call.url);
    const host = bareHost(url.hostname);
    if (url.username || url.password) return { ok: false, code: 'blocked_url' };
    if (!o.testHosts?.includes(host)) {
      if (o.privateHosts.includes(host)) return { ok: false, code: 'blocked_url' };
      assertHostAllowed(url, []);
    }
    const res = await fetch(url, {
      method: call.method,
      headers: [...headers],
      ...(call.body !== undefined ? { body: call.body } : {}),
      redirect: 'manual',
      dispatcher: agentFor(o),
      signal: AbortSignal.timeout(o.timeoutMs ?? HTTP_TIMEOUT_MS),
    });
    // a redirect could lead anywhere, the internal network included
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, code: 'http_redirect', status: res.status };
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of res.body ?? []) {
      const buf = Buffer.from(chunk as Uint8Array);
      size += buf.length;
      // leaving the loop cancels the body
      if (size > (o.maxBytes ?? HTTP_ANSWER_MAX)) {
        return { ok: false, code: 'http_too_large', status: res.status };
      }
      chunks.push(buf);
    }
    return { ok: true, status: res.status, body: Buffer.concat(chunks) };
  } catch (err) {
    return { ok: false, code: failureOf(err) };
  }
}

/** One request; never throws for what the other side does. Nothing of it may be logged (AD-006). */
export async function sendHttp(
  call: HttpCall,
  auth: HttpAuth | null,
  o: HttpOptions,
): Promise<HttpAnswer> {
  const started = Date.now();
  const fail = (code: HttpFailure, status?: number): HttpAnswer => ({
    ok: false,
    code,
    ...(status !== undefined ? { status } : {}),
    text: '',
    durationMs: Date.now() - started,
  });
  const headers = new Headers({ accept: 'application/json', 'user-agent': 'SuperBaileys' });
  try {
    for (const h of call.headers) headers.set(h.name, h.value);
    if (call.body !== undefined) headers.set('content-type', 'application/json');
    // last, so nothing typed in the step replaces it
    if (auth) headers.set(auth.name, auth.value);
  } catch (err) {
    return fail(failureOf(err));
  }
  const r = await request(call, headers, o);
  if (!r.ok) return fail(r.code, r.status);
  const raw = r.body.toString('utf8').replace(/^\ufeff/, '');
  return {
    ok: r.status >= 200 && r.status < 300,
    status: r.status,
    text: maskSecrets(raw, auth ? [auth.value, ...auth.mask] : []),
    durationMs: Date.now() - started,
  };
}

/** The bytes of a public file, asked with no credential; a code when there are none. */
export async function getFile(
  url: string,
  o: HttpOptions & { accept: string },
): Promise<{ ok: true; body: Buffer } | { ok: false; code: HttpFailure | 'http_status' }> {
  const headers = new Headers({ accept: o.accept, 'user-agent': 'SuperBaileys' });
  const r = await request({ method: 'GET', url, headers: [] }, headers, o);
  if (!r.ok) return { ok: false, code: r.code };
  return r.status >= 200 && r.status < 300 && r.body.length > 0
    ? { ok: true, body: r.body }
    : { ok: false, code: 'http_status' };
}
