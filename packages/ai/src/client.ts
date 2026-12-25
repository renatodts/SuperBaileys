import { lookup as dnsLookup } from 'node:dns';
import { Agent, type Dispatcher, FormData, fetch } from 'undici';
import { AiError, redactProviderMessage } from './errors.js';
import { assertHostAllowed, guardedLookup } from './guard.js';
import { type Connection, type Preset, presetOf, workersAiModelOk } from './presets.js';
import { wellFormedDeep } from './text.js';

// OpenAI Chat Completions over guarded `fetch` (13-ai-agents door 3, AD-034). No vendor SDK:
// LiteLLM, OpenRouter, OpenAI and the native compatibility layers all accept this wire format.

/** A piece of a message that carries images; `url` is a base64 `data:` address (76-ai-vision). */
export type ContentPart =
  { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null | ContentPart[];
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

/** A user message with its text and one JPEG. */
export const imageMessage = (text: string, jpeg: Buffer): ChatMessage => ({
  role: 'user',
  content: [
    { type: 'text', text },
    { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpeg.toString('base64')}` } },
  ],
});

export const hasImages = (messages: readonly ChatMessage[]): boolean =>
  messages.some(
    (m) => Array.isArray(m.content) && m.content.some((part) => part.type === 'image_url'),
  );

/** The same messages with only their text, as if no image had been sent. */
export const withoutImages = (messages: readonly ChatMessage[]): ChatMessage[] =>
  messages.map((m) =>
    Array.isArray(m.content)
      ? {
          ...m,
          content: m.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join(''),
        }
      : m,
  );

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema of the arguments. */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
  /** Any other field the provider set (Gemini's `extra_content`), sent back as received (18-ai-tools 8a). */
  [extra: string]: unknown;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  /** Left out of the request when undefined (criterion 22). */
  temperature?: number;
  maxTokens: number;
  tools?: ToolSpec[];
  /** Overrides the client's timeout for this call; never sent (50-bot-builder criterion 4). */
  timeoutMs?: number;
}

export interface ChatResult {
  text: string;
  toolCalls: ToolCall[];
  finishReason: string | null;
  promptTokens: number;
  completionTokens: number;
}

export interface AiClientOptions {
  /** Hostnames exempt from the network guard (`AI_PRIVATE_HOSTS`). */
  privateHosts: readonly string[];
  timeoutMs: number;
  /** Tests inject a dispatcher; production uses the guarded agent. */
  dispatcher?: Dispatcher;
  /** Tests only: the DNS behind the guarded agents. */
  resolve?: typeof dnsLookup;
}

/** One audio file for `/audio/transcriptions` (27-audio-transcription criterion 4). */
export interface TranscribeRequest {
  model: string;
  file: Buffer;
  /** `audio.<ext>`: the provider reads the format from the extension. */
  fileName: string;
  mimetype: string;
}

/** Texts for `/embeddings` (132-knowledge-by-meaning). */
export interface EmbedRequest {
  model: string;
  input: string[];
  timeoutMs?: number;
}

export interface EmbedResult {
  /** One for each text, in its order. */
  vectors: number[][];
  tokens: number;
}

/** What a provider says about its models. */
export interface ModelList {
  models: string[];
  /** The ones it says accept images; null when it does not say (76-ai-vision criterion 11). */
  images: string[] | null;
  /** The ones it says make embeddings, empty where it never says; null when it was asked and did not answer (AD-152). */
  embeddings: string[] | null;
}

export interface AiClient {
  describeModels(conn: Connection): Promise<ModelList>;
  chat(conn: Connection, req: ChatRequest): Promise<ChatResult>;
  /** The text of an audio; `language` is never sent (`gpt-transcribe` refuses it). */
  transcribe(conn: Connection, req: TranscribeRequest): Promise<{ text: string }>;
  embed(conn: Connection, req: EmbedRequest): Promise<EmbedResult>;
}

/** The multipart body of a transcription (exported for tests of criterion 4). */
export function transcribeForm(req: TranscribeRequest, preset?: Preset): FormData {
  const form = new FormData();
  form.set('model', req.model);
  if (preset?.transcribeResponseFormat !== false) form.set('response_format', 'json');
  form.set('file', new Blob([new Uint8Array(req.file)], { type: req.mimetype }), req.fileName);
  return form;
}

/** The body `chat` sends for a request (exported for tests of criterion 22). */
export function chatBody(conn: Connection, req: ChatRequest): Record<string, unknown> {
  const preset = presetOf(conn.preset);
  const body: Record<string, unknown> = {
    model: req.model,
    // no lone surrogate ever reaches a provider, whatever produced the text
    messages: wellFormedDeep(req.messages),
    [preset.maxTokensParam]: req.maxTokens,
  };
  if (req.temperature !== undefined && req.temperature !== null) {
    body.temperature = Math.min(req.temperature, preset.temperatureMax);
  }
  if (req.tools && req.tools.length > 0) {
    body.tools = req.tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
  }
  return body;
}

/** Headers of a request; the key only ever travels here (criterion 37). */
export function requestHeaders(conn: Connection): Record<string, string> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (conn.apiKey) {
    headers.authorization = `Bearer ${conn.apiKey}`;
    for (const [k, v] of Object.entries(presetOf(conn.preset).keyHeaders ?? {})) {
      headers[k] = v.replace('{key}', conn.apiKey);
    }
  } else {
    for (const [k, v] of Object.entries(presetOf(conn.preset).keyHeaders ?? {})) {
      if (!v.includes('{key}')) headers[k] = v;
    }
  }
  return headers;
}

const BODY_MAX = 2 * 1024 * 1024;
/** A batch of 20 of the longest vectors, written out as text. */
const EMBEDDINGS_BODY_MAX = 10 * 1024 * 1024;
/** LiteLLM's extra answer about its models is worth waiting only this long. */
const MODEL_INFO_TIMEOUT_MS = 10_000;

const sorted = (names: string[]) => [...new Set(names)].sort((a, b) => a.localeCompare(b));

const namesOf = (names: unknown[]) =>
  sorted(names.filter((n): n is string => typeof n === 'string' && n.length > 0));

interface LitellmModel {
  model_name?: unknown;
  model_info?: { supports_vision?: unknown; mode?: unknown } | null;
}

/** Whether an entry of `/models` says its model accepts images; undefined when it says nothing. */
function entrySeesImages(entry: unknown): boolean | undefined {
  const m = (entry ?? {}) as {
    /** OpenRouter */
    architecture?: { input_modalities?: unknown } | null;
    /** Mistral `vision`, Anthropic `image_input` */
    capabilities?: { vision?: unknown; image_input?: { supported?: unknown } | null } | null;
  };
  const inputs = m.architecture?.input_modalities;
  if (Array.isArray(inputs)) return inputs.includes('image');
  const said = [m.capabilities?.vision, m.capabilities?.image_input?.supported];
  return said.find((v) => typeof v === 'boolean') as boolean | undefined;
}

/** The names whose answer is yes; null when no entry says anything. */
function imageModels(entries: { name: unknown; sees: boolean | undefined }[]): string[] | null {
  if (entries.every((e) => e.sees === undefined)) return null;
  return sorted(
    entries.flatMap((e) => (e.sees && typeof e.name === 'string' && e.name ? [e.name] : [])),
  );
}

export function createAiClient(opts: AiClientOptions): AiClient {
  const dispatcher = opts.dispatcher ?? createGuardedAgent(opts.privateHosts, opts.resolve);
  // apart, so no call of a workspace's connection takes a socket open to the installation's network (AD-151)
  const publicDispatcher = opts.dispatcher ?? createGuardedAgent([], opts.resolve);

  async function call(
    conn: Connection,
    path: string,
    init: {
      method: 'GET' | 'POST';
      body?: unknown;
      form?: FormData;
      timeoutMs?: number;
      bodyMax?: number;
    },
    onStatus: (status: number, text: string) => AiError | null,
  ): Promise<unknown> {
    const url = new URL(`${conn.baseUrl}${path}`);
    assertHostAllowed(url, conn.publicOnly ? [] : opts.privateHosts);
    const headers = requestHeaders(conn);
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    const secrets = conn.apiKey ? [conn.apiKey] : [];
    let res: Awaited<ReturnType<typeof fetch>>;
    try {
      res = await fetch(url, {
        method: init.method,
        headers,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        // undici sets the multipart content type with its boundary
        ...(init.form ? { body: init.form } : {}),
        redirect: 'manual',
        dispatcher: conn.publicOnly ? publicDispatcher : dispatcher,
        signal: AbortSignal.timeout(init.timeoutMs ?? opts.timeoutMs),
      });
    } catch (err) {
      throw networkError(err);
    }
    // A redirect could lead anywhere, the internal network included (criterion 8).
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      throw new AiError('blocked_url', res.status);
    }
    let text: string;
    try {
      text = await readLimited(res, init.bodyMax ?? BODY_MAX);
    } catch (err) {
      throw networkError(err);
    }
    if (res.status < 200 || res.status >= 300) {
      const message = redactProviderMessage(errorMessage(text), secrets);
      const mapped = onStatus(res.status, text);
      if (mapped) throw new AiError(mapped.code, res.status, message || undefined);
      throw new AiError(statusCode(res.status), res.status, message || undefined);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new AiError('ai_bad_response', res.status);
    }
  }

  async function workersAiTranscribe(conn: Connection, req: TranscribeRequest) {
    if (!workersAiModelOk(req.model)) throw new AiError('ai_model_not_found');
    const json = await call(
      { ...conn, baseUrl: accountBase(conn.baseUrl) },
      `/ai/run/${req.model}`,
      { method: 'POST', body: { audio: req.file.toString('base64') } },
      workersAiError,
    );
    const env = json as { success?: unknown; result?: { text?: unknown } } | null;
    const text = env?.result?.text;
    if (env?.success === false || typeof text !== 'string') throw new AiError('ai_bad_response');
    return { text };
  }

  /** A route that only some servers have and that says more of their models: [] without it, null when it does not answer. */
  async function saidIn(conn: Connection, path: string): Promise<unknown[] | null> {
    try {
      const json = await call(
        conn,
        path,
        { method: 'GET', timeoutMs: Math.min(opts.timeoutMs, MODEL_INFO_TIMEOUT_MS) },
        () => null,
      );
      const data = (json as { data?: unknown } | null)?.data;
      return Array.isArray(data) ? data : [];
    } catch (err) {
      if (err instanceof AiError) return err.status === 404 || err.status === 405 ? [] : null;
      throw err;
    }
  }

  /** LiteLLM says what each model is for and accepts in a route of its own. */
  async function litellmSays(conn: Connection): Promise<Omit<ModelList, 'models'>> {
    const data = (await saidIn(conn, '/model/info')) as LitellmModel[] | null;
    if (!data) return { images: null, embeddings: null };
    return {
      images: imageModels(
        data.map((m) => {
          const sees = m?.model_info?.supports_vision;
          return { name: m?.model_name, sees: typeof sees === 'boolean' ? sees : undefined };
        }),
      ),
      embeddings: namesOf(
        data.filter((m) => m?.model_info?.mode === 'embedding').map((m) => m.model_name),
      ),
    };
  }

  return {
    async describeModels(conn) {
      if (presetOf(conn.preset).transcribeWire === 'workers-ai') {
        // Cloudflare lists an account's models outside the OpenAI-compatible base (AD-058)
        const all: { name?: unknown; task?: { name?: unknown } | null }[] = [];
        // pages of 100 until a short page, at most 5 (the catalog has fewer than 500 models)
        for (let page = 1; page <= 5; page++) {
          const json = await call(
            { ...conn, baseUrl: accountBase(conn.baseUrl) },
            `/ai/models/search?per_page=100&page=${page}`,
            { method: 'GET' },
            () => null,
          );
          const result = (json as { result?: unknown }).result;
          if (!Array.isArray(result)) throw new AiError('ai_bad_response');
          all.push(...result.filter((m) => m && typeof m === 'object'));
          if (result.length < 100) break;
        }
        return {
          models: namesOf(all.map((m) => m.name)),
          images: null,
          embeddings: namesOf(
            all.filter((m) => m.task?.name === 'Text Embeddings').map((m) => m.name),
          ),
        };
      }
      const json = await call(conn, '/models', { method: 'GET' }, (status) =>
        status >= 400 && status < 500 && ![401, 403, 429].includes(status)
          ? new AiError('ai_models_unavailable')
          : null,
      );
      const data = (json as { data?: unknown }).data;
      if (!Array.isArray(data)) throw new AiError('ai_bad_response');
      const ids = data
        .map((m) => (m && typeof m === 'object' ? (m as { id?: unknown }).id : undefined))
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
        // Gemini lists `models/<name>`; its calls and our suggestions use the name (133-model-picker 12)
        .map((id) => (conn.preset === 'gemini' ? id.replace(/^models\//, '') : id));
      const said = imageModels(data.map((m) => ({ name: m?.id, sees: entrySeesImages(m) })));
      if (conn.preset === 'openrouter') {
        // it leaves them out of `/models`
        const rows = (await saidIn(conn, '/embeddings/models')) as { id?: unknown }[] | null;
        const embeddings = rows && namesOf(rows.map((m) => m?.id));
        return { models: sorted([...ids, ...(embeddings ?? [])]), images: said, embeddings };
      }
      const asks = conn.preset === 'litellm' || conn.preset === 'custom';
      const more = asks ? await litellmSays(conn) : { images: null, embeddings: [] };
      return { models: sorted(ids), images: said ?? more.images, embeddings: more.embeddings };
    },

    async chat(conn, req) {
      const json = await call(
        conn,
        '/chat/completions',
        {
          method: 'POST',
          body: chatBody(conn, req),
          ...(req.timeoutMs !== undefined ? { timeoutMs: req.timeoutMs } : {}),
        },
        modelNotFound,
      );
      return parseChat(json);
    },

    async transcribe(conn, req) {
      const preset = presetOf(conn.preset);
      if (preset.transcribeWire === 'workers-ai') return workersAiTranscribe(conn, req);
      const json = await call(
        conn,
        '/audio/transcriptions',
        { method: 'POST', form: transcribeForm(req, presetOf(conn.preset)) },
        modelNotFound,
      );
      const text = (json as { text?: unknown } | null)?.text;
      if (typeof text !== 'string') throw new AiError('ai_bad_response');
      return { text };
    },

    async embed(conn, req) {
      const json = await call(
        conn,
        '/embeddings',
        {
          method: 'POST',
          body: { model: req.model, input: wellFormedDeep(req.input) },
          bodyMax: EMBEDDINGS_BODY_MAX,
          ...(req.timeoutMs !== undefined ? { timeoutMs: req.timeoutMs } : {}),
        },
        presetOf(conn.preset).transcribeWire === 'workers-ai' ? workersAiError : modelNotFound,
      );
      return parseEmbeddings(json, req.input);
    },
  };
}

const EMBEDDING_NUMBERS_MAX = 8192;

/** Refuses anything but one vector of the same size for each text. */
export function parseEmbeddings(json: unknown, input: readonly string[]): EmbedResult {
  const body = json as { data?: unknown; usage?: { prompt_tokens?: unknown } | null } | null;
  const data = Array.isArray(body?.data) ? body.data : [];
  const vectors: number[][] = [];
  data.forEach((d: { index?: unknown; embedding?: unknown } | null, i) => {
    const at = typeof d?.index === 'number' ? d.index : i;
    const v = d?.embedding;
    if (Array.isArray(v) && v.every((n) => Number.isFinite(n)) && v.some((n) => n !== 0)) {
      vectors[at] = v as number[];
    }
  });
  const size = vectors[0]?.length ?? 0;
  if (
    vectors.length !== input.length ||
    size > EMBEDDING_NUMBERS_MAX ||
    input.some((_, i) => vectors[i]?.length !== size)
  ) {
    throw new AiError('ai_bad_response');
  }
  const said = body?.usage?.prompt_tokens;
  return {
    vectors,
    // some do not count: about 4 characters for each token
    tokens:
      typeof said === 'number' && Number.isFinite(said) && said > 0
        ? Math.round(said)
        : Math.ceil(input.reduce((n, t) => n + t.length, 0) / 4),
  };
}

export function parseChat(json: unknown): ChatResult {
  const choice = (json as { choices?: unknown[] })?.choices?.[0] as
    | { message?: { content?: unknown; tool_calls?: unknown }; finish_reason?: unknown }
    | undefined;
  if (!choice || typeof choice !== 'object' || !choice.message) {
    throw new AiError('ai_bad_response');
  }
  const content = choice.message.content;
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .map((p) =>
              p && typeof p === 'object' ? String((p as { text?: unknown }).text ?? '') : '',
            )
            .join('')
        : '';
  const rawCalls = Array.isArray(choice.message.tool_calls) ? choice.message.tool_calls : [];
  const toolCalls: ToolCall[] = rawCalls.flatMap((c) => {
    const fn = (c as { function?: { name?: unknown; arguments?: unknown } })?.function;
    if (!fn || typeof fn.name !== 'string') return [];
    return [
      {
        ...(c as Record<string, unknown>),
        id: String((c as { id?: unknown }).id ?? ''),
        type: 'function' as const,
        function: {
          name: fn.name,
          arguments:
            typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
        },
      },
    ];
  });
  const usage = (json as { usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } })
    .usage;
  const n = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0;
  return {
    text,
    toolCalls,
    finishReason: typeof choice.finish_reason === 'string' ? choice.finish_reason : null,
    promptTokens: n(usage?.prompt_tokens),
    completionTokens: n(usage?.completion_tokens),
  };
}

function statusCode(status: number) {
  if (status === 401 || status === 403) return 'ai_auth' as const;
  if (status === 429) return 'ai_rate_limited' as const;
  return 'ai_provider_error' as const;
}

/** The provider's error message: OpenAI's `{error: {message}}`, a plain `{message}` or the text. */
/**
 * A 404, or Mistral's 400 for an unknown model (`type: invalid_model`, code 1500; AD-055), means
 * the model is not served by the connection.
 */
export function modelNotFound(status: number, text: string): AiError | null {
  if (status === 404) return new AiError('ai_model_not_found');
  if (status !== 400) return null;
  try {
    const j = JSON.parse(text) as {
      object?: unknown;
      type?: unknown;
      code?: unknown;
      error?: unknown;
    };
    const e = (j.error && typeof j.error === 'object' ? j.error : j) as {
      type?: unknown;
      code?: unknown;
    };
    // code 1500 alone only on Mistral's error shape: another provider's 1500 means something else
    if (e.type === 'invalid_model' || (j.object === 'error' && String(e.code) === '1500')) {
      return new AiError('ai_model_not_found');
    }
  } catch {
    // not JSON
  }
  return null;
}

/** FastAPI-style `{detail: [{msg}]}`, as Mistral answers a 422 (alone or under `message`). */
function detailMessage(v: unknown): string | null {
  const d = (v as { detail?: unknown } | null)?.detail;
  if (typeof d === 'string') return d;
  if (Array.isArray(d) && d[0] && typeof d[0] === 'object') {
    const m = (d[0] as { msg?: unknown }).msg;
    if (typeof m === 'string') return m;
  }
  return null;
}

/** `<account>/ai/v1` -> `<account>`, where Cloudflare's own routes live (AD-058). */
export function accountBase(baseUrl: string): string {
  return baseUrl.replace(/\/ai\/v1$/, '');
}

/**
 * Cloudflare's codes (developers.cloudflare.com/workers-ai/platform/errors): 5007 and 3042 are
 * an unknown model, 3036 the used-up daily free allocation (not worth a retry before tomorrow).
 */
export function workersAiError(status: number, text: string): AiError | null {
  if (status === 404) return new AiError('ai_model_not_found');
  let code: unknown;
  try {
    const j = JSON.parse(text) as { errors?: { code?: unknown }[]; error?: { code?: unknown } };
    // its OpenAI-compatible routes answer with OpenAI's shape
    code = j.errors?.[0]?.code ?? Number(j.error?.code);
  } catch {
    return null;
  }
  if (code === 5007 || code === 3042) return new AiError('ai_model_not_found');
  if (code === 3036) return new AiError('ai_quota_exhausted');
  return null;
}

export function errorMessage(text: string): string {
  try {
    const j = JSON.parse(text) as { error?: unknown; message?: unknown };
    if (j.error && typeof j.error === 'object') {
      const m = (j.error as { message?: unknown }).message;
      if (typeof m === 'string') return m;
    }
    if (typeof j.error === 'string') return j.error;
    if (typeof j.message === 'string') return j.message;
    const detail = detailMessage(j.message && typeof j.message === 'object' ? j.message : j);
    if (detail) return detail;
    // Cloudflare's v4 envelope: `{success: false, errors: [{code, message}]}`
    const errors = (j as { errors?: unknown }).errors;
    if (Array.isArray(errors) && errors[0] && typeof errors[0] === 'object') {
      const m = (errors[0] as { message?: unknown }).message;
      if (typeof m === 'string') return m;
    }
    if (Array.isArray(j) && j[0] && typeof j[0] === 'object') {
      const m = (j[0] as { error?: { message?: unknown } }).error?.message;
      if (typeof m === 'string') return m;
    }
  } catch {
    // not JSON
  }
  return text.slice(0, 1000);
}

async function readLimited(res: Awaited<ReturnType<typeof fetch>>, max: number): Promise<string> {
  if (!res.body) return '';
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    const buf = Buffer.from(chunk as Uint8Array);
    size += buf.length;
    if (size > max) throw new AiError('ai_bad_response', res.status);
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function networkError(err: unknown): AiError {
  if (err instanceof AiError) return err;
  const e = err as { name?: string; cause?: unknown; code?: string };
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return new AiError('ai_timeout');
  let cause: unknown = e?.cause;
  for (let i = 0; i < 4 && cause; i++) {
    if (cause instanceof AiError) return cause;
    const c = cause as { name?: string; cause?: unknown };
    if (c.name === 'TimeoutError') return new AiError('ai_timeout');
    cause = c.cause;
  }
  return new AiError('ai_unreachable');
}

/**
 * The undici dispatcher every AI request goes through. An IP-literal host never reaches the
 * lookup hook (net.connect skips DNS for it), so `assertHostAllowed` checks literals per request.
 */
export function createGuardedAgent(
  privateHosts: readonly string[],
  resolve: typeof dnsLookup = dnsLookup,
): Agent {
  return new Agent({
    connect: { lookup: guardedLookup(privateHosts, resolve) },
    headersTimeout: 0,
    bodyTimeout: 0,
  });
}
