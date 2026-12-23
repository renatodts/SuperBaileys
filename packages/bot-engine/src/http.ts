import { storedText } from './field-text.js';
import type { ProblemCode, Step } from './flow.js';
import { VAR_NAME } from './variables.js';

// The "HTTP request" step (51-http-integrations door 2): its rules, the request built from its
// template and the run's variables, and what the answer leaves in variables. Pure: the call itself
// is `sendHttp` of packages/ai, the credential is added by the caller.

export type HttpStep = Extract<Step, { type: 'http' }>;
export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export const HTTP_URL_MAX = 2000;
export const HTTP_BODY_MAX = 8000;
export const HTTP_HEADERS_MAX = 10;
export const HTTP_HEADER_VALUE_MAX = 1000;
export const HTTP_SAVES_MAX = 20;
export const HTTP_PATH_MAX = 200;
/** Each saved value is cut here (criterion 14). */
export const HTTP_VALUE_MAX = 500;
/** Calls one run may make before it ends as a loop (criterion 17). */
export const HTTP_CALLS_PER_RUN = 20;

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/;
/** Headers the client or the credential sets, or that would change how the request is framed. */
const RESERVED = new Set([
  'accept-encoding',
  'authorization',
  'connection',
  'content-encoding',
  'content-length',
  'content-type',
  'cookie',
  'expect',
  'host',
  'keep-alive',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'user-agent',
]);

/** Whether a header may be typed by hand (step) or named by an "API key" credential. */
export function isFreeHeaderName(name: string): boolean {
  const n = name.toLowerCase();
  return HEADER_NAME.test(name) && !RESERVED.has(n) && !n.startsWith('proxy-');
}

const TOKEN = /\{\{\s*([a-z][a-z0-9_]{0,39})\s*\}\}/gi;
/** `https://host[:port]`, then the part that takes variables. */
const ADDRESS = /^(https:\/\/[^/?#{}\s@\\]+)((?:[/?][^#\s\\]*)?)$/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters never enter a request
const CONTROL = /[\u0000-\u001f\u007f]/g;

/** The host (and port, when not 443) a step's address calls; null when the address is invalid. */
export function httpSiteOf(address: string): string | null {
  const m = ADDRESS.exec(blankTokens(address.trim()));
  if (!m) return null;
  try {
    return new URL(m[1] as string).host || null;
  } catch {
    return null;
  }
}

/** The address with each variable as `{{x}}`, so spaces inside the braces do not matter. */
const blankTokens = (s: string) => s.replace(TOKEN, '{{x}}');

/**
 * Writes the variables into a JSON template (criterion 11): inside a string, escaped; outside, as
 * the number, `true`, `false` or `null` it is, else as a JSON string. The result keeps the
 * template's shape whatever the values are.
 */
export function fillJson(template: string, value: (key: string) => string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < template.length; ) {
    TOKEN.lastIndex = i;
    const m = template.startsWith('{{', i) ? TOKEN.exec(template) : null;
    if (m && m.index === i) {
      const v = value((m[1] as string).toLowerCase());
      if (inString) out += JSON.stringify(v).slice(1, -1);
      else out += JSON_LITERAL.test(v) ? v : JSON.stringify(v);
      i += m[0].length;
      continue;
    }
    const ch = template[i] as string;
    if (inString && ch === '\\') {
      out += template.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === '"') inString = !inString;
    out += ch;
    i += 1;
  }
  TOKEN.lastIndex = 0;
  return out;
}
const JSON_LITERAL = /^(?:-?(?:0|[1-9]\d{0,14})(?:\.\d{1,15})?|true|false|null)$/;

const isJson = (s: string) => {
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
};

/** A dotted path into a JSON answer; empty = the whole answer (criterion 14). */
export const isJsonPath = (path: string) =>
  path === '' ||
  (path.length <= HTTP_PATH_MAX &&
    !path.split('.').some((p) => p === '') &&
    path.search(CONTROL) === -1);

/** "Save from the response" and a webhook's variables: valid paths, distinct variable names. */
export function savesOk(saves: { path: string; name: string }[]): boolean {
  return (
    saves.length <= HTTP_SAVES_MAX &&
    new Set(saves.map((s) => s.name)).size === saves.length &&
    // `{{nome}}` always is the contact's name
    saves.every((s) => VAR_NAME.test(s.name) && s.name !== 'nome' && isJsonPath(s.path))
  );
}

/** Problems of an `http` step's own shape (criterion 8); the credential is checked by the caller. */
export function httpStepProblems(step: HttpStep): ProblemCode[] {
  const out: ProblemCode[] = [];
  if (step.url.length > HTTP_URL_MAX || httpSiteOf(step.url) === null) out.push('invalid_http_url');
  const body = step.body?.trim() ?? '';
  if (body) {
    const ok =
      step.method !== 'GET' &&
      body.length <= HTTP_BODY_MAX &&
      ['0', 'a'].every((v) => isJson(fillJson(body, () => v)));
    if (!ok) out.push('invalid_http_body');
  }
  const headers = step.headers ?? [];
  const names = headers.map((h) => h.name.toLowerCase());
  if (
    headers.length > HTTP_HEADERS_MAX ||
    new Set(names).size !== names.length ||
    headers.some(
      (h) =>
        !isFreeHeaderName(h.name) ||
        h.value.length > HTTP_HEADER_VALUE_MAX ||
        h.value.search(CONTROL) !== -1,
    )
  ) {
    out.push('invalid_http_header');
  }
  if (!savesOk(step.save ?? [])) out.push('invalid_http_save');
  return out;
}

export interface HttpRequest {
  method: HttpMethod;
  url: string;
  headers: { name: string; value: string }[];
  body?: string;
}

/** The values a request may use: `{{nome}}`, the run's variables, the contact's fields, as stored. */
export function requestValue(
  ctx: { name: string | null; fields: Record<string, unknown> },
  vars: Record<string, string>,
): (key: string) => string {
  return (key) => {
    if (key === 'nome') return ctx.name ?? '';
    if (Object.hasOwn(vars, key)) return vars[key] ?? '';
    const v = Object.hasOwn(ctx.fields, key) ? ctx.fields[key] : undefined;
    return storedText(v);
  };
}

const wellFormed = (s: string) =>
  s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '');

/**
 * The request of a step (criterion 11), or null when a variable would change which address is
 * called: a part of the path that ends up empty, `.` or `..`.
 */
export function buildRequest(step: HttpStep, value: (key: string) => string): HttpRequest | null {
  const address = step.url.trim();
  const m = ADDRESS.exec(blankTokens(address));
  if (!m) return null;
  const origin = m[1] as string;
  const rest = address.slice(origin.length);
  const q = rest.indexOf('?');
  const path = q === -1 ? rest : rest.slice(0, q);
  const query = q === -1 ? '' : rest.slice(q);
  const fill = (s: string) =>
    s.replace(TOKEN, (_, key: string) => encodeURIComponent(wellFormed(value(key.toLowerCase()))));
  const parts: string[] = [];
  for (const part of path.split('/')) {
    const filled = fill(part);
    if (filled !== part && ['', '.', '..'].includes(filled.replace(/%2e/gi, '.'))) return null;
    parts.push(filled);
  }
  const url = `${origin}${parts.join('/')}${fill(query)}`;
  const headers = (step.headers ?? []).map((h) => ({
    name: h.name,
    value: h.value
      .replace(TOKEN, (_, key: string) => wellFormed(value(key.toLowerCase())))
      .replace(CONTROL, ' ')
      // a header holds one byte per character; anything wider travels percent-encoded
      .replace(/[^\u0020-\u00ff]+/g, (wide) => encodeURIComponent(wide))
      .trim(),
  }));
  const body = step.body?.trim();
  return {
    method: step.method,
    url,
    headers,
    ...(body && step.method !== 'GET' ? { body: fillJson(body, value) } : {}),
  };
}

function textOf(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s: string;
  try {
    s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  } catch {
    // nested deeper than the runtime can write
    return '';
  }
  return wellFormed(s.replace(CONTROL, ' ').slice(0, HTTP_VALUE_MAX)).trim();
}

/** The value at a dotted path as text, '' when missing (criterion 14). Own properties only. */
export function readPath(json: unknown, path: string): string {
  let v = json;
  for (const key of path === '' ? [] : path.split('.')) {
    if (typeof v !== 'object' || v === null || !Object.hasOwn(v, key)) return '';
    v = (v as Record<string, unknown>)[key];
  }
  return textOf(v);
}

/** The variables an answer leaves; every one is set, empty when the answer has no such value. */
export function readSaves(
  text: string | undefined,
  saves: { path: string; name: string }[] | undefined,
): Record<string, string> {
  let json: unknown;
  try {
    json = JSON.parse(text ?? '');
  } catch {
    json = undefined;
  }
  return Object.fromEntries((saves ?? []).map((s) => [s.name, readPath(json, s.path)]));
}
