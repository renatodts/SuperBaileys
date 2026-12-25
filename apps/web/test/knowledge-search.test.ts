import { describe, expect, it } from 'vitest';
import { connectionUse, inUseText } from '../lib/ai';
import { type KnowledgeSearchSetting, searchErrorText, searchState } from '../lib/knowledge-search';
import { en } from './tr';

// 132-knowledge-by-meaning criteria 11 and 18: what the screens say.

const base: KnowledgeSearchSetting = {
  workspaceId: 'w',
  connectionId: 'c',
  model: 'm',
  documents: 3,
  ready: 1,
  error: null,
  retryAt: null,
};
const state = (s: Partial<KnowledgeSearchSetting>) => searchState(en, { ...base, ...s });

describe('the state of the search', () => {
  it('follows the documents', () => {
    expect(state({ connectionId: null }).kind).toBe('off');
    expect(state({ documents: 0, ready: 0 }).kind).toBe('empty');
    expect(state({}).kind).toBe('preparing');
    expect(state({ ready: 3 }).kind).toBe('ready');
  });

  it('says why it stopped, and what happens meanwhile', () => {
    expect(state({ error: 'budget_exhausted' }).kind).toBe('limit');
    const text = (error: string, retryAt: string | null = null) =>
      (state({ error, retryAt }) as { text: string }).text;
    expect(text('ai_quota_exhausted', '2026-12-26T00:05:00Z')).toMatch(/comes back by itself on/);
    expect(state({ error: 'ai_auth' }).kind).toBe('key');
    // who may put the key right depends on whose connection it is
    expect(searchErrorText(en, 'ai_auth', {}, true)).toMatch(/administrator can fix it/);
    expect(searchErrorText(en, 'ai_auth')).toMatch(/in Connections/);
    expect(text('ai_timeout')).toMatch(/keep trying\. Agents are searching by words\.$/);
  });

  it('names the search among what holds a connection', () => {
    const body = {
      agents: 1,
      agentNames: [{ name: 'Lia', workspace: 'Acme' }],
      transcriptions: 1,
      workspaces: ['Acme'],
      searches: 1,
      searchWorkspaces: ['Acme'],
    };
    expect(inUseText(en, body)).toBe(
      'In use by the agent Lia (Acme), by the audio transcription of Acme and by the knowledge base search of Acme. Change the connection before deleting it.',
    );
    expect(connectionUse(en, { agents: 1, transcriptions: 0, searches: 1 })).toBe(
      'Used by 1 agent · Knowledge base search',
    );
  });
});
