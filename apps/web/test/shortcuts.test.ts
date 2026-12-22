import { describe, expect, it } from 'vitest';
import {
  ariaKeys,
  canSwitchConversation,
  escapeAction,
  focusOnOpen,
  formatKeys,
  type KeyEventLike,
  MAC_DEAD_KEY_CODES,
  matchShortcut,
  mayRefocus,
  neighbourConversation,
  remainingText,
  SHORTCUTS,
  shortcutAllowed,
  shortcutLabels,
} from '../lib/shortcuts';
import { pt } from './tr';

// 17-chat-focus-keys: the registry and the rules behind focus and shortcuts.

function ev(over: Partial<KeyEventLike>): KeyEventLike {
  return {
    key: '',
    code: '',
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    repeat: false,
    ...over,
  };
}

describe('registry rules (criterion 16)', () => {
  it('never uses Ctrl or ⌘, Alt with ←/→, or a Mac dead-key letter', () => {
    for (const s of SHORTCUTS) {
      const k = s.keys as Record<string, unknown>;
      expect(k.ctrl, s.id).toBeUndefined();
      expect(k.meta, s.id).toBeUndefined();
      if (s.keys.alt) {
        expect(['ArrowLeft', 'ArrowRight'], s.id).not.toContain(s.keys.code);
        expect(MAC_DEAD_KEY_CODES, s.id).not.toContain(s.keys.code);
        expect(s.keys.code, s.id).toMatch(/^(Key[A-Z]|ArrowUp|ArrowDown)$/);
      } else {
        // Delete: only the flow canvas's selected arrow (49-flow-canvas criterion 8)
        expect(['Enter', 'Escape', '?', 'Delete'], s.id).toContain(s.keys.key);
      }
    }
  });

  it('no two shortcuts live in the same state share keys', () => {
    const overlaps = (a: string, b: string) => a === 'always' || b === 'always' || a === b;
    for (const [i, a] of SHORTCUTS.entries()) {
      for (const b of SHORTCUTS.slice(i + 1)) {
        if (!overlaps(a.when, b.when)) continue;
        expect(JSON.stringify(a.keys), `${a.id} vs ${b.id}`).not.toBe(JSON.stringify(b.keys));
      }
    }
  });

  it('has unique ids and Portuguese labels', () => {
    expect(new Set(SHORTCUTS.map((s) => s.id)).size).toBe(SHORTCUTS.length);
    expect(shortcutLabels(pt).record).toBe('Gravar áudio');
  });

  it('has no shortcut for Nota interna, Assumir, Transferir or Resolver (Out of scope)', () => {
    const labels = Object.values(shortcutLabels(pt)).join(' ').toLowerCase();
    for (const w of ['nota', 'assumir', 'transferir', 'resolver']) expect(labels).not.toContain(w);
  });
});

describe('matchShortcut (criteria 6, 8, 13, 14, 17)', () => {
  it('matches Alt+letter by physical key, also a Mac ⌥R that types ®', () => {
    expect(matchShortcut(ev({ altKey: true, code: 'KeyR', key: 'r' }), 'idle')).toBe('record');
    expect(matchShortcut(ev({ altKey: true, code: 'KeyR', key: '®' }), 'idle')).toBe('record');
    expect(matchShortcut(ev({ altKey: true, code: 'KeyA', key: 'å' }), 'idle')).toBe('attach');
    expect(matchShortcut(ev({ altKey: true, code: 'KeyM', key: 'µ' }), 'idle')).toBe('focus-box');
    expect(matchShortcut(ev({ altKey: true, code: 'ArrowDown', key: 'ArrowDown' }), 'idle')).toBe(
      'next-conversation',
    );
    expect(matchShortcut(ev({ altKey: true, code: 'ArrowUp', key: 'ArrowUp' }), 'idle')).toBe(
      'prev-conversation',
    );
  });

  it('never matches with Ctrl or ⌘ (AltGr on Windows ABNT2 is Ctrl+Alt)', () => {
    expect(matchShortcut(ev({ altKey: true, ctrlKey: true, code: 'KeyR' }), 'idle')).toBeNull();
    expect(matchShortcut(ev({ altKey: true, metaKey: true, code: 'KeyR' }), 'idle')).toBeNull();
    // AltGr+Q types "/" on ABNT2, AltGr+W "?"
    expect(
      matchShortcut(ev({ altKey: true, ctrlKey: true, code: 'KeyW', key: '?' }), 'idle'),
    ).toBeNull();
  });

  it('never matches Alt+Shift+letter, a dead key or an auto-repeat', () => {
    expect(matchShortcut(ev({ altKey: true, shiftKey: true, code: 'KeyR' }), 'idle')).toBeNull();
    expect(matchShortcut(ev({ altKey: true, code: 'KeyN', key: 'Dead' }), 'idle')).toBeNull();
    expect(matchShortcut(ev({ altKey: true, code: 'KeyE', key: 'Dead' }), 'idle')).toBeNull();
    expect(
      matchShortcut(
        ev({ altKey: true, code: 'ArrowDown', key: 'ArrowDown', repeat: true }),
        'idle',
      ),
    ).toBeNull();
  });

  it('plain letters and Alt+N are no shortcut', () => {
    expect(matchShortcut(ev({ code: 'KeyR', key: 'r' }), 'idle')).toBeNull();
    expect(matchShortcut(ev({ altKey: true, code: 'KeyN', key: 'n' }), 'idle')).toBeNull();
  });

  it('Esc is the reply when idle and the recording while recording', () => {
    expect(matchShortcut(ev({ key: 'Escape', code: 'Escape' }), 'idle')).toBe('cancel-reply');
    expect(matchShortcut(ev({ key: 'Escape', code: 'Escape' }), 'recording')).toBe(
      'cancel-recording',
    );
  });

  it('only some shortcuts live while recording', () => {
    expect(matchShortcut(ev({ altKey: true, code: 'KeyR' }), 'recording')).toBeNull();
    expect(matchShortcut(ev({ altKey: true, code: 'ArrowDown' }), 'recording')).toBeNull();
  });

  it('Enter is handled by the focused element, never dispatched', () => {
    expect(matchShortcut(ev({ key: 'Enter', code: 'Enter' }), 'idle')).toBeNull();
    expect(matchShortcut(ev({ key: 'Enter', code: 'Enter' }), 'recording')).toBeNull();
  });

  it('"?" matches with Shift, on any layout position', () => {
    expect(matchShortcut(ev({ key: '?', code: 'Slash', shiftKey: true }), 'idle')).toBe('help');
    expect(matchShortcut(ev({ key: '?', code: 'IntlRo', shiftKey: true }), 'recording')).toBe(
      'help',
    );
  });
});

describe('shortcutAllowed (criteria 18, 19)', () => {
  it('acts from the composer, the list, the timeline and the body only', () => {
    for (const p of ['box', 'composer', 'list', 'timeline', 'body'] as const) {
      expect(shortcutAllowed('record', p, false), p).toBe(true);
    }
    expect(shortcutAllowed('record', 'other', false)).toBe(false);
    expect(shortcutAllowed('cancel-recording', 'composer', false)).toBe(true);
  });

  it('never while a dialog is open', () => {
    expect(shortcutAllowed('record', 'box', true)).toBe(false);
    expect(shortcutAllowed('help', 'body', true)).toBe(false);
  });

  it('"?" types in the message box', () => {
    expect(shortcutAllowed('help', 'box', false)).toBe(false);
    expect(shortcutAllowed('help', 'list', false)).toBe(true);
  });
});

describe('focus rules (criteria 2, 4, 5a, 8, 9, 13a, 13b)', () => {
  it('focuses on open only with a fine pointer and an enabled box', () => {
    expect(focusOnOpen({ finePointer: true, boxEnabled: true })).toBe(true);
    expect(focusOnOpen({ finePointer: false, boxEnabled: true })).toBe(false);
    expect(focusOnOpen({ finePointer: true, boxEnabled: false })).toBe(false);
  });

  it('refocuses after a slow send only from the composer or the body', () => {
    expect(mayRefocus('box')).toBe(true);
    expect(mayRefocus('composer')).toBe(true);
    expect(mayRefocus('body')).toBe(true);
    expect(mayRefocus('other')).toBe(false);
    expect(mayRefocus('list')).toBe(false);
  });

  it('Esc cancels the recording first, then the reply', () => {
    expect(escapeAction({ recording: true, replying: true })).toBe('cancel-recording');
    expect(escapeAction({ recording: false, replying: true })).toBe('cancel-reply');
    expect(escapeAction({ recording: false, replying: false })).toBeNull();
  });

  it('removes only the sent text', () => {
    expect(remainingText('ok', 'ok')).toBe('');
    expect(remainingText('okbom dia', 'ok')).toBe('bom dia');
    expect(remainingText('ok\nbom dia', 'ok')).toBe('bom dia');
    expect(remainingText('o', 'ok')).toBe('o');
    expect(remainingText('outro texto', 'ok')).toBe('outro texto');
  });

  it('never switches conversation over work in progress', () => {
    const idle = { text: '', hasFile: false, replying: false, recording: false };
    expect(canSwitchConversation(idle)).toBe(true);
    expect(canSwitchConversation({ ...idle, text: 'oi' })).toBe(false);
    expect(canSwitchConversation({ ...idle, text: '  ' })).toBe(true);
    expect(canSwitchConversation({ ...idle, hasFile: true })).toBe(false);
    expect(canSwitchConversation({ ...idle, replying: true })).toBe(false);
    expect(canSwitchConversation({ ...idle, recording: true })).toBe(false);
    // a send still running: its failure must be seen here (31-enter-race criterion 4)
    expect(canSwitchConversation({ ...idle, sending: true })).toBe(false);
  });

  it('computes the neighbour from the list as it is at the key press', () => {
    expect(neighbourConversation(['A', 'B', 'C'], 'B', 'next')).toBe('C');
    expect(neighbourConversation(['A', 'B', 'C'], 'B', 'prev')).toBe('A');
    // C moved to the top after a new message: B is now last
    expect(neighbourConversation(['C', 'A', 'B'], 'B', 'next')).toBeNull();
    expect(neighbourConversation(['A', 'B'], 'A', 'prev')).toBeNull();
    expect(neighbourConversation(['A', 'B'], null, 'next')).toBe('A');
    expect(neighbourConversation(['A', 'B'], 'Z', 'next')).toBe('A');
    expect(neighbourConversation(['A', 'B'], null, 'prev')).toBeNull();
    expect(neighbourConversation([], null, 'next')).toBeNull();
  });
});

describe('labels (criteria 10, 11)', () => {
  it('writes keys for a Mac and for the rest', () => {
    expect(formatKeys('record', true)).toEqual(['⌥', 'R']);
    expect(formatKeys('record', false)).toEqual(['Alt', 'R']);
    expect(formatKeys('next-conversation', false)).toEqual(['Alt', '↓']);
    expect(formatKeys('cancel-recording', false)).toEqual(['Esc']);
    expect(formatKeys('newline', true)).toEqual(['⇧', '↩ Enter']);
  });

  it('gives aria-keyshortcuts values', () => {
    expect(ariaKeys('record')).toBe('Alt+R');
    expect(ariaKeys('attach')).toBe('Alt+A');
    expect(ariaKeys('send')).toBe('Enter');
    expect(ariaKeys('cancel-recording')).toBe('Escape');
    expect(ariaKeys('next-conversation')).toBe('Alt+ArrowDown');
  });
});
