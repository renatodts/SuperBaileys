import { describe, expect, it } from 'vitest';
import {
  type BuilderDraft,
  type BuilderState,
  builderErrorText,
  checkText,
  choicesActive,
  clearSessions,
  emptySession,
  type Line,
  lost,
  modelFor,
  type Preview,
  type PreviewItem,
  progressText,
  proposalLight,
  readSession,
  resumed,
  type Session,
  sessionKey,
  stepTitle,
  transcript,
  turnErrorText,
  undoQuestion,
  withApplied,
  withResult,
  withTurn,
  withUndone,
  writeSession,
} from '../lib/builder';
import { en, pt } from './tr';

// 50-bot-builder: the panel's conversation, storage and words (criteria 3-5, 10-14, 16-21).

class FakeStorage {
  map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}

const draft: BuilderDraft = { v: 1, items: [{}], summary: 's', missing: [] };
const none: BuilderDraft = { v: 1, items: [], summary: '', missing: [] };
const preview: Preview = { items: [], warnings: ['x'], names: {} };
const user = (text: string): Line => ({ who: 'user', text });

describe('the check of a proposal (104-builder-review)', () => {
  it('claims "everything" only for ok, and an unknown status is not a check', () => {
    const say = (status: string) => checkText(pt, { status, requests: [] });
    const all = ['ok', 'open', 'unconfirmed', 'skipped', 'new-one'].map(say);
    expect(all.filter((t) => t.includes('faz tudo'))).toEqual([say('ok')]);
    expect(say('new-one')).toBe(say('skipped'));
  });

  it('goes with the reply, and a step this page does not know is still work', () => {
    const check = { status: 'ok', requests: [{ text: 'Vender', state: 'done' }] };
    const s = withResult(pt, emptySession(), { reply: 'Oi', check, draft, preview });
    expect(s.lines.at(-1)).toMatchObject({ text: 'Oi', check });
    expect(progressText(pt, { code: 'fixing', count: 1 })).toBe('Corrigindo 1 ponto');
    expect(progressText(pt, { code: 'new-one' })).toBe('Trabalhando no seu pedido');
  });
});

describe('the stored conversation', () => {
  it('is kept per person and workspace, and "Sign out" forgets all of them', () => {
    const st = new FakeStorage();
    st.setItem('other', '1');
    const a = { ...emptySession(), lines: [user('oi')], turnId: 't1' };
    writeSession(st, sessionKey('u', 'x'), a);
    writeSession(st, sessionKey('u', 'y'), { ...a, lines: [user('ola')] });
    expect(readSession(st, sessionKey('u', 'x'))).toEqual(a);
    expect(readSession(st, sessionKey('v', 'x')).lines).toEqual([]);
    // kept in the names v0.1.0 reads (124-departments criterion 5)
    const steps = { d: { type: 'department', departmentId: 'x' } };
    const flow = { version: 2, start: 'd', steps };
    const item = { kind: 'flow', id: 'f', isNew: true, patch: { flow } };
    const kept = { ...a, draft: { summary: '', items: [item] } } as unknown as typeof a;
    writeSession(st, sessionKey('u', 'd'), kept);
    expect(st.getItem(sessionKey('u', 'd'))).toContain('"d":{"type":"queue","queueId":"x"}');
    expect(readSession(st, sessionKey('u', 'd'))).toEqual(kept);
    clearSessions(st);
    expect([...st.map.keys()]).toEqual(['other']);
  });

  it('starts empty when the storage is broken, foreign or blocked', () => {
    const st = new FakeStorage();
    st.setItem('k', '{"v":9}');
    expect(readSession(st, 'k')).toEqual(emptySession());
    st.setItem('k', '{');
    expect(readSession(st, 'k')).toEqual(emptySession());
    expect(readSession(null, 'k')).toEqual(emptySession());
    const full = {
      ...st,
      length: 0,
      key: () => null,
      getItem: () => null,
      removeItem: () => undefined,
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(() => writeSession(full, 'k', { ...emptySession(), lines: [user('oi')] })).not.toThrow();
  });
});

describe('the conversation', () => {
  it('sends the last 30 messages, choices included and failures left out', () => {
    const lines: Line[] = [
      ...Array.from({ length: 40 }, (_, i) => user(`m${i}`)),
      { who: 'builder', text: 'Qual tom?', choices: ['Formal', 'Leve'] },
      { who: 'system', text: 'A IA parou antes de terminar.', retry: true },
      user('x'.repeat(5000)),
    ];
    const t = transcript(lines);
    expect(t).toHaveLength(30);
    expect(t.at(-2)).toEqual({ role: 'assistant', content: 'Qual tom?\n(Formal / Leve)' });
    expect(t.at(-1)?.role).toBe('user');
    expect(t.at(-1)?.content).toHaveLength(4000);
  });

  it('keeps only the last question clickable', () => {
    const q: Line = { who: 'builder', text: 'Qual?', choices: ['A'] };
    expect(choicesActive([user('a'), q], 1)).toBe(true);
    expect(choicesActive([q, user('A')], 0)).toBe(false);
  });

  it('keeps the proposal on screen when a turn fails or is lost', () => {
    const s: Session = { ...emptySession(), lines: [user('a')], draft, preview, turnId: 't' };
    const failed = withResult(pt, s, { error: { code: 'ai_timeout' }, draft, preview: null });
    expect(failed).toMatchObject({ draft, preview, turnId: null });
    expect(failed.lines.at(-1)).toMatchObject({ who: 'system', retry: true });
    expect(lost(pt, s)).toMatchObject({ draft, preview, turnId: null });
    // a turn that ended well decides what is proposed
    expect(withResult(pt, s, { reply: 'ok', draft: none, preview: null }).preview).toBeNull();
  });

  it('offers "Try again" for a message whose turn never came, and takes it back', () => {
    const s = resumed(pt, { ...emptySession(), lines: [user('a')] });
    expect(s.lines.at(-1)).toMatchObject({ retry: true });
    expect(withTurn(s, 't')).toMatchObject({ turnId: 't', lines: [user('a')] });
    expect(resumed(pt, { ...emptySession(), lines: [user('a')], turnId: 't' }).turnId).toBe('t');
  });

  it('links what was applied, and drops the links on undo', () => {
    const s = { ...emptySession(), lines: [user('a')], draft, preview };
    const flow = { kind: 'flow' as const, id: 'f', name: 'Loja', created: true };
    const agent = { kind: 'agent' as const, id: 'g', name: 'Lia', created: false };
    const applied = withApplied(pt, s, [flow, agent]);
    expect(applied).toMatchObject({ draft: null, preview: null });
    expect(applied.lines.at(-1)?.links?.map((l) => l.href)).toEqual(['/bots/f', '/bots/ai/g']);
    expect(applied.lines.at(-1)?.text).toContain('Escolha este bot na página Dispositivos');
    expect(withApplied(pt, s, [agent]).lines.at(-1)?.text).toBe('Mudanças aplicadas.');
    const undone = withUndone(pt, applied, [{ name: 'Lia', kinds: ['tags', 'mcpTools'] }]);
    expect(undone.lines.at(-2)?.links).toEqual([]);
    // the language can change between the two
    expect(withUndone(en, applied, []).lines.at(-2)?.links).toEqual([]);
    expect(undone.lines.at(-1)?.text).toContain('ficaram de fora: Lia: Etiquetas, Ferramentas MCP');
    expect(undoQuestion(pt, [flow, agent])).toBe(
      'Desfazer a última aplicação? Serão excluídos: Loja. Voltam ao que eram: Lia.',
    );
    expect(undoQuestion(pt, [flow])).toBe('Desfazer a última aplicação? Serão excluídos: Loja.');
  });
});

describe('models and words', () => {
  const m = (model: string) => ({ connectionId: 'c', connection: 'OpenAI', model });
  const state: BuilderState = {
    models: [m('a'), m('b'), m('c')],
    suggested: m('b'),
    lastApply: null,
  };

  it('uses the chosen model, then the one on screen, then the suggested one', () => {
    const pick = (model: string) => ({ connectionId: 'c', model });
    expect(modelFor(state, pick('c'), pick('a'))?.model).toBe('c');
    expect(modelFor(state, pick('gone'), pick('a'))?.model).toBe('a');
    expect(modelFor(state, null, pick('gone'))?.model).toBe('b');
    expect(modelFor({ ...state, models: [], suggested: null }, null)).toBeNull();
  });

  it('names what is in the way', () => {
    expect(builderErrorText(pt, 'builder_stale', { item: 'Lia' })).toBe(
      '“Lia” mudou depois desta prévia. Peça à IA para refazer a proposta.',
    );
    expect(builderErrorText(pt, 'undo_blocked', { items: ['Loja'] })).toBe(
      'Não dá para desfazer: “Loja” mudou ou está em uso desde a aplicação.',
    );
    expect(builderErrorText(pt, 'undo_blocked', { items: ['A', 'B', 'C'] })).toContain(
      '“A”, “B” e “C” mudaram ou estão em uso',
    );
    expect(builderErrorText(pt, 'undo_blocked', { items: [] })).toBe(
      'Não dá mais para desfazer esta aplicação.',
    );
    expect(
      builderErrorText(pt, 'invalid_flow', {
        item: 'Loja',
        problems: [{ code: 'missing_tag', stepId: 'marca' }],
      }),
    ).toContain('Passo marca:');
    expect(turnErrorText(pt, { code: 'builder_limit' })).toContain('dividir em partes');
    // a builder call may take longer than the 60 seconds the shared text names
    expect(turnErrorText(pt, { code: 'ai_timeout' })).not.toContain('60');
  });
});

it('lights new and changed blocks with their arrows (criterion 13)', () => {
  const item: PreviewItem = {
    kind: 'flow',
    id: 'f',
    name: 'Loja',
    isNew: false,
    settings: [],
    lists: [],
    steps: [
      { id: 'oi', type: 'message', change: 'changed', before: ['a'], after: ['b'] },
      { id: 'velho', type: 'message', change: 'removed', before: ['a'], after: null },
    ],
    flow: {
      version: 2,
      start: 'oi',
      steps: {
        oi: { type: 'message', text: 'Oi', next: 'fim' },
        fim: { type: 'end', text: 'Tchau' },
      },
    },
  };
  expect(proposalLight(pt, item)).toEqual({
    kind: 'proposal',
    nodes: ['oi'],
    edges: [expect.stringMatching(/^oi:/)],
  });
  expect(item.steps.map((s) => stepTitle(pt, s))[1]).toMatch(/^− .* velho \(sai\)$/);
});
