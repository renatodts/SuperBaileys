import { describe, expect, it, vi } from 'vitest';
import { DealDrafts, hasTyped, NOTHING_TYPED } from '../lib/deal-drafts';

// 87-chat-sales-panel criteria 9, 10: a new deal outlives the form it is typed in.

function setup() {
  const answers: { ok: (id: string) => void; no: (err: unknown) => void }[] = [];
  const create = vi.fn(
    (_body: Record<string, unknown>) =>
      new Promise<{ id: string }>((resolve, reject) => {
        answers.push({ ok: (id) => resolve({ id }), no: reject });
      }),
  );
  let n = 0;
  const drafts = new DealDrafts({ create, newId: () => `r${++n}` });
  const answer = (i = 0) => answers[i] as (typeof answers)[number];
  return { drafts, create, answer };
}

describe('what was typed', () => {
  it('is kept by conversation, and only a discard clears it', () => {
    const { drafts } = setup();
    const heard = vi.fn();
    drafts.subscribe(heard);
    drafts.show('a', { at: 'form' });
    drafts.type('a', { value: '10' });
    drafts.type('a', { title: 'Cake' });
    expect(drafts.get('a').typed).toMatchObject({ value: '10', title: 'Cake' });
    expect(drafts.get('b')).toMatchObject({ typed: NOTHING_TYPED, view: { at: 'list' } });
    expect(drafts.get('a')).toBe(drafts.get('a'));
    expect(drafts.hasWork()).toBe(true);
    expect(heard).toHaveBeenCalledTimes(3);
    const before = drafts.get('a').requestId;
    drafts.discard('a');
    expect(drafts.get('a')).toMatchObject({ typed: NOTHING_TYPED, view: { at: 'list' } });
    expect(drafts.get('a').requestId).not.toBe(before);
    expect(drafts.hasWork()).toBe(false);
  });

  it('counts whatever the person filled in', () => {
    expect(hasTyped(NOTHING_TYPED)).toBe(false);
    for (const change of [
      { picked: { a: 1 } },
      { value: '1' },
      { fields: { color: 'red' } },
      { title: '' },
      { ownerId: '' },
      { place: { pipelineId: 'p' } },
      { closeOn: '2026-12-23' },
      { terms: { discount: '', shipping: '', received: { amount: null } } },
    ]) {
      expect(hasTyped({ ...NOTHING_TYPED, ...change })).toBe(true);
    }
    // opening a part of the form is not filling it in
    expect(hasTyped({ ...NOTHING_TYPED, valueOpen: true, termsOpen: true })).toBe(false);
  });
});

describe('the save', () => {
  it('is one at a time, and what it made closes the form', async () => {
    const { drafts, create, answer } = setup();
    drafts.show('a', { at: 'form' });
    drafts.type('a', { value: '10' });
    const { requestId } = drafts.get('a');
    const saving = drafts.save('a', { title: 'Cake' }, true);
    expect(drafts.get('a').busy).toBe('won');
    expect(await drafts.save('a', { title: 'Cake' }, true)).toBeNull();
    drafts.discard('a');
    expect(drafts.get('a').typed.value).toBe('10');
    expect(create.mock.calls).toEqual([[{ requestId, title: 'Cake', won: true }]]);
    answer().ok('d1');
    expect(await saving).toEqual({ id: 'd1', existed: false, won: true });
    expect(drafts.get('a')).toMatchObject({
      typed: NOTHING_TYPED,
      busy: null,
      saved: 1,
      view: { at: 'deal', id: 'd1', won: true },
    });
    expect(drafts.get('a').requestId).not.toBe(requestId);
  });

  it('goes back to the list with a deal of the pipeline', async () => {
    const { drafts, answer } = setup();
    const saving = drafts.save('a', {}, false);
    answer().ok('d1');
    await saving;
    expect(drafts.get('a').view).toEqual({ at: 'list' });
  });

  it('keeps what was typed and the same request when it is refused', async () => {
    const { drafts, create, answer } = setup();
    drafts.type('a', { value: '10' });
    const saving = drafts.save('a', {}, false);
    const err = { code: 'stage_gone' };
    answer().no(err);
    expect(await saving).toBeNull();
    expect(drafts.get('a')).toMatchObject({ busy: null, refused: { err }, typed: { value: '10' } });
    void drafts.save('a', {}, false);
    expect(drafts.get('a').refused).toBeNull();
    expect(create.mock.calls[1]?.[0].requestId).toBe(create.mock.calls[0]?.[0].requestId);
  });

  it('shows the deal a lost answer had made', async () => {
    const { drafts, answer } = setup();
    const saving = drafts.save('a', {}, false);
    answer().no({ code: 'deal_exists', body: { id: 'd1' } });
    await saving;
    expect(drafts.get('a').view).toEqual({ at: 'deal', id: 'd1', existed: true, won: false });
  });
});

describe('a conversation joined into another', () => {
  it('takes the draft along, also while it saves', async () => {
    const { drafts, answer } = setup();
    drafts.type('a', { value: '10' });
    const saving = drafts.save('a', {}, true);
    drafts.move('a', 'b');
    expect(drafts.get('b')).toMatchObject({ busy: 'won', typed: { value: '10' } });
    answer().ok('d1');
    await saving;
    expect(drafts.get('b').view).toMatchObject({ at: 'deal', id: 'd1' });
    expect(drafts.get('a').view).toEqual({ at: 'list' });
  });

  it('never replaces what is being typed there', () => {
    const { drafts } = setup();
    drafts.type('a', { value: '10' });
    drafts.type('b', { value: '20' });
    drafts.move('a', 'b');
    expect(drafts.get('b').typed.value).toBe('20');
    drafts.move('c', 'b');
    expect(drafts.get('b').typed.value).toBe('20');
  });
});
