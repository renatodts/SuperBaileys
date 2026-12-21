import type { lookup as dnsLookup } from 'node:dns';
import { type Agent, fetch } from 'undici';
import { createGuardedAgent } from './client.js';
import { assertHostAllowed, bareHost } from './guard.js';

// The call of a flow's "Requisição HTTP" step (51-http-integrations criteria 12-14): one guarded
// request to an address a company admin typed. No redirects, no private hosts, a small answer.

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
  /** Tests only: a DNS stub. */
  resolve?: typeof dnsLookup;
  /** Tests only: hosts reached whatever their address and scheme (a local fake server). */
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

/** Replaces every form of the credential an answer may echo (criterion 14). */
export function maskSecrets(text: string, mask: readonly string[]): string {
  const forms = new Set(
    mask
      .filter((m) => m.length >= 4)
      .flatMap((m) => [m, encodeURIComponent(m), JSON.stringify(m).slice(1, -1)]),
  );
  let out = text;
  for (const f of [...forms].sort((a, b) => b.length - a.length)) out = out.split(f).join('•••');
  return out;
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
  try {
    const url = new URL(call.url);
    const host = bareHost(url.hostname);
    if (url.username || url.password) return fail('blocked_url');
    if (!o.testHosts?.includes(host)) {
      if (o.privateHosts.includes(host)) return fail('blocked_url');
      assertHostAllowed(url, []);
    }
    const headers = new Headers({ accept: 'application/json', 'user-agent': 'SuperBaileys' });
    for (const h of call.headers) headers.set(h.name, h.value);
    if (call.body !== undefined) headers.set('content-type', 'application/json');
    // last, so nothing typed in the step replaces it
    if (auth) headers.set(auth.name, auth.value);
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
      return fail('http_redirect', res.status);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of res.body ?? []) {
      const buf = Buffer.from(chunk as Uint8Array);
      size += buf.length;
      // leaving the loop cancels the body
      if (size > HTTP_ANSWER_MAX) return fail('http_too_large', res.status);
      chunks.push(buf);
    }
    const raw = Buffer.concat(chunks)
      .toString('utf8')
      .replace(/^\ufeff/, '');
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      text: maskSecrets(raw, auth ? [auth.value, ...auth.mask] : []),
      durationMs: Date.now() - started,
    };
  } catch (err) {
    return fail(failureOf(err));
  }
}
