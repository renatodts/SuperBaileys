import { describe, expect, it } from 'vitest';
import { seesImages } from '../lib/ai';
import { hasNone, LIST_CUT, modelGroups, modelUse, offTheList } from '../lib/models';
import { en as tr } from './tr';

// 133-model-picker criteria 5, 8, 12.

describe('the models a field offers', () => {
  it('reads what a model is for from its name', () => {
    const of = (use: ReturnType<typeof modelUse>, ...names: string[]) => {
      for (const n of names) expect([n, modelUse(n)]).toEqual([n, use]);
    };
    of(
      'chat',
      'gpt-4o-mini',
      'claude-sonnet-4-5',
      'amazon/nova-pro',
      '@cf/meta/llama-3.1-8b-instruct',
    );
    of('audio', '@cf/openai/whisper-large-v3-turbo', 'gpt-4o-transcribe', 'voxtral-mini-latest');
    of('audio', '@cf/deepgram/nova-3');
    of('embedding', '@cf/baai/bge-m3', 'text-embedding-3-small', 'paraphrase-multilingual');
    of(null, '@cf/baai/bge-reranker-base', 'gpt-4o-mini-tts', 'dall-e-3', 'llama-guard-4');
  });

  it('puts the ones of the field first and hides none', () => {
    const models = ['bge-m3', 'gpt-4o', 'whisper-1'];
    expect(modelGroups(tr, { models, embeddings: [] }, 'audio').map((g) => g.options)).toEqual([
      ['whisper-1'],
      ['bge-m3', 'gpt-4o'],
    ]);
  });

  it('offers the knowledge base search only what makes embeddings, by what the provider says or by the name', () => {
    const offered = (models: string[], said: string[]) =>
      modelGroups(tr, { models, embeddings: said }, 'embedding').map((g) => g.options);
    expect(offered(['bge-m3', 'gpt-4o', 'whisper-1', 'busca'], ['busca'])).toEqual([
      ['bge-m3', 'busca'],
    ]);
    expect(offered(['chatgpt/gpt-6-luna'], [])).toEqual([[]]);
    // and never as one that chats
    const list = { models: ['gpt-4o', 'busca'], embeddings: ['busca'] };
    expect(modelGroups(tr, list, 'chat').map((g) => g.options)).toEqual([['gpt-4o'], ['busca']]);
    expect(offTheList('gpt-4o', list, 'embedding')).toBe(true);
    // none is said only when the provider answered
    expect(hasNone({ models: ['gpt-4o'], embeddings: [] }, 'embedding')).toBe(true);
    expect(hasNone({ models: ['gpt-4o'], embeddings: null }, 'embedding')).toBe(false);
  });

  it('says a model is off the list only when that means something', () => {
    const list = ['gpt-4o', 'models/gemini-3', 'llama3:latest', 'claude-x-20260101'];
    const listed = (models: string[]) => ({ models, embeddings: [] });
    const off = (m: string) => offTheList(m, listed(list), 'chat');
    expect(off('gpt-4p')).toBe(true);
    expect(off('claude-x-2')).toBe(true);
    for (const m of [
      '',
      'gpt-4o',
      'gemini-3',
      'llama3',
      'gpt-4o:free',
      'claude-x',
      'claude-x-latest',
    ])
      expect([m, off(m)]).toEqual([m, false]);
    // a model that only chats is not one of the search's
    expect(offTheList('gpt-4o', listed(['gpt-4o', 'bge-m3']), 'embedding')).toBe(true);
    // no list, a list with nothing for this use, a list that was cut
    expect(offTheList('x', listed([]), 'chat')).toBe(false);
    expect(offTheList('x', listed(['gpt-4o']), 'embedding')).toBe(false);
    expect(
      offTheList('x', listed(Array.from({ length: LIST_CUT }, (_, i) => `m${i}`)), 'chat'),
    ).toBe(false);
  });

  it('knows that a model sees photos however Gemini writes its name', () => {
    const c = { imageModels: ['gemini-3'], knownImageModels: [] };
    expect(seesImages('models/gemini-3', c, null)).toBe(true);
    expect(seesImages('gemini-4', c, null)).toBe(false);
  });
});
