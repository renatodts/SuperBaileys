import type { BinaryNode } from 'baileys';
import { describe, expect, it } from 'vitest';
import { isAutomaticStanza, StanzaNotes, stanzaShape } from '../src/stanza.js';

const RECIPIENT = '5511888887777@s.whatsapp.net';
const node = (children: BinaryNode[], attrs: Record<string, string> = {}): BinaryNode => ({
  tag: 'message',
  attrs: { id: 'M1', t: '1800000000', recipient: RECIPIENT, ...attrs },
  content: [
    ...children,
    { tag: 'enc', attrs: { v: '2', type: 'msg' }, content: new Uint8Array(4) },
  ],
});
const biz = (auto_response: string): BinaryNode => ({ tag: 'biz', attrs: { auto_response } });

describe('the mark of an automatic reply (67-automatic-replies)', () => {
  it('reads <automated/> and <biz auto_response> (criterion 1)', () => {
    expect(isAutomaticStanza(node([{ tag: 'automated', attrs: {} }]))).toBe(true);
    expect(isAutomaticStanza(node([biz('greeting')]))).toBe(true);
    expect(isAutomaticStanza(node([]))).toBe(false);
    expect(isAutomaticStanza(node([{ tag: 'biz', attrs: {} }]))).toBe(false);
    expect(isAutomaticStanza({ tag: 'message', attrs: {} })).toBe(false);
  });

  it.each(['', 'false', 'False', '0', 'none', 'NONE'])('takes %j as no mark (criterion 1)', (v) => {
    expect(isAutomaticStanza(node([biz(v)]))).toBe(false);
  });

  it('describes names, never ids or numbers (criterion 2)', () => {
    const shape = stanzaShape(node([biz('Greeting')]));
    expect(shape).toBe('message[id,recipient,t] biz[auto_response]=greeting enc[type,v]');
    expect(stanzaShape(node([biz('5511888887777')]))).toContain('biz[auto_response]=other');
  });

  it('notes a marked group message, which has no recipient (criterion 1)', () => {
    const notes = new StanzaNotes();
    notes.note({
      tag: 'message',
      attrs: { id: 'G1', from: '1@g.us', participant: '2@lid' },
      content: [biz('away')],
    });
    expect(notes.of('G1')?.automatic).toBe(true);
  });

  it('keeps a mark when a resend comes without it (criterion 1)', () => {
    const notes = new StanzaNotes();
    notes.note(node([biz('away')]));
    notes.note(node([]));
    expect(notes.of('M1')).toMatchObject({ automatic: true });
    expect(notes.of('M1')?.shape).toContain('biz');
  });

  it('is not pushed out by other people and forgets the oldest of its own', () => {
    const notes = new StanzaNotes();
    notes.note(node([biz('away')]));
    for (let i = 0; i < 3000; i++) {
      notes.note({ tag: 'message', attrs: { id: `G${i}`, from: '1@g.us' }, content: [] });
    }
    expect(notes.of('M1')?.automatic).toBe(true);
    expect(notes.of('G1')).toBeUndefined();
    for (let i = 0; i < 1000; i++) notes.note(node([], { id: `N${i}` }));
    expect(notes.of('M1')).toBeUndefined();
    expect(notes.of('N999')?.automatic).toBe(false);
  });
});
