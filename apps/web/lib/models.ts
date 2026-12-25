// The models a field offers (133-model-picker): what each is for, read from its name because the
// providers have no common field for it, and when a name is worth a second look.

import type { Translate } from './i18n';

export type ModelUse = 'chat' | 'audio' | 'embedding';

/** The api cuts a list here (`MODELS_LISTED`): past it, a name that is missing says nothing. */
export const LIST_CUT = 2000;

// a word of a name: between `-`, `/`, `.`, `:`, `_`, `@` or its ends
const word = (words: string) => new RegExp(`(^|[^a-z0-9])(${words})([^a-z0-9]|$)`);
const NOT_TEXT = [
  word(
    'tts|image|images|imagen|veo|sora|lyria|aura|moderation|guard|safeguard|flux|rerank|reranker|melotts|orpheus|realtime|translate',
  ),
  /dall-e|stable-diffusion|gpt-image/,
];
const EMBEDDING = [
  /embed|sentence-transformers|paraphrase|mpnet/,
  /(^|[^a-z0-9])(bge|e5|gte|minilm|voyage)([^a-z0-9]|$)/,
];
const AUDIO = [
  /whisper|transcri|voxtral|parakeet|canary/,
  word('asr|stt'),
  /deepgram\/(nova|flux)/,
];

/** What a model is for, or null when it is for none of the panel's fields. */
export function modelUse(name: string): ModelUse | null {
  const n = name.toLowerCase();
  const is = (rules: RegExp[]) => rules.some((r) => r.test(n));
  if (is([word('rerank|reranker|tts')])) return null;
  if (is(AUDIO)) return 'audio';
  if (is(EMBEDDING)) return 'embedding';
  return is(NOT_TEXT) ? null : 'chat';
}

export interface Listed {
  models: readonly string[];
  /** The ones the provider says make embeddings; null when it did not answer. */
  embeddings: readonly string[] | null;
}

/** The same, but what the provider says of a model comes before its name. */
const useIn = (list: Listed, name: string) =>
  list.embeddings?.includes(name) ? 'embedding' : modelUse(name);

export const modelsFor = (list: Listed, use: ModelUse) =>
  list.models.filter((m) => useIn(list, m) === use);

/** Whether the connection surely has none of this use: the provider answered, and the list is whole. */
export const hasNone = (list: Listed, use: ModelUse) =>
  list.embeddings !== null && list.models.length < LIST_CUT && modelsFor(list, use).length === 0;

const heading = (tr: Translate, use: 'chat' | 'audio') =>
  tr(use === 'chat' ? 'ai.modelsForConversations' : 'ai.modelsForTranscription');

/**
 * The models of this use first, the others under a heading of their own: a guess never hides one. Only the
 * search of the knowledge base lists its own alone, because no other model works there (AD-152).
 */
export function modelGroups(tr: Translate, list: Listed, use: ModelUse) {
  const options = modelsFor(list, use);
  if (use === 'embedding') return [{ options }];
  return [
    { label: heading(tr, use), options },
    { label: tr('ai.otherModels'), options: list.models.filter((m) => useIn(list, m) !== use) },
  ];
}

/** Gemini writes a model as `models/<name>` or `<name>`: it is one model. */
const bare = (name: string) => name.replace(/^models\//, '');
export const sameModel = (a: string, b: string) => bare(a) === bare(b);

/**
 * Whether the field says that the model is not on the list. Not for what providers take without
 * listing it: a variant (`x:free`), Ollama's `latest`, the short name of a dated model.
 */
export function offTheList(model: string, list: Listed, use: ModelUse): boolean {
  const name = bare(model.trim());
  const own = modelsFor(list, use);
  if (!name || list.models.length >= LIST_CUT || own.length === 0) return false;
  const models = use === 'embedding' ? own : list.models;
  const plain = name.replace(/:[^:/]+$/, '');
  const undated = `${name.replace(/-latest$/, '')}-`;
  return !models.map(bare).some((m) => {
    if (m === name || m === plain || m === `${name}:latest`) return true;
    return m.startsWith(undated) && /^\d{8}$/.test(m.slice(undated.length));
  });
}
