// The keyboard shortcut registry (17-chat-focus-keys, `.specs/ui-guidelines.md`). Every shortcut
// the app answers is listed here once: the dispatchers, the tooltips and the "Atalhos de teclado"
// dialog all read this file, so a key is never bound twice or shown wrong. Pure, so it is tested.

import type { Translate } from './i18n';

export type ShortcutId =
  | 'send'
  | 'newline'
  | 'record'
  | 'send-voice'
  | 'cancel-recording'
  | 'cancel-reply'
  | 'attach'
  | 'focus-box'
  | 'next-conversation'
  | 'prev-conversation'
  | 'help'
  | 'board-delete-arrow';

export type ShortcutGroup = 'message' | 'recording' | 'conversations' | 'flow';

/**
 * When a shortcut is live: `idle` (not recording), `recording`, or `always`. Two shortcuts may
 * share keys only when their states never overlap (Enter sends text when idle and the voice note
 * while recording; Esc cancels the reply when idle and the recording while recording).
 */
export type ShortcutWhen = 'idle' | 'recording' | 'always';

export interface Keys {
  alt?: boolean;
  shift?: boolean;
  /** Physical key (`KeyboardEvent.code`): letters and arrows, so ⌥R on a Mac still matches. */
  code?: string;
  /** Produced key (`KeyboardEvent.key`): Enter, Escape, "?" (layout-dependent position). */
  key?: string;
}

export interface Shortcut {
  id: ShortcutId;
  group: ShortcutGroup;
  when: ShortcutWhen;
  keys: Keys;
  /**
   * `dispatch`: matched by a document listener through `matchShortcut`; `native`: the element
   * that has focus handles it (the message box's Enter, the focused button's Enter), listed so the
   * tooltip and the dialog show it.
   */
  handled: 'dispatch' | 'native';
}

export const SHORTCUTS: readonly Shortcut[] = [
  {
    id: 'send',
    group: 'message',
    when: 'idle',
    keys: { key: 'Enter' },
    handled: 'native',
  },
  {
    id: 'newline',
    group: 'message',
    when: 'idle',
    keys: { shift: true, key: 'Enter' },
    handled: 'native',
  },
  {
    id: 'cancel-reply',
    group: 'message',
    when: 'idle',
    keys: { key: 'Escape' },
    handled: 'dispatch',
  },
  {
    id: 'attach',
    group: 'message',
    when: 'idle',
    keys: { alt: true, code: 'KeyA' },
    handled: 'dispatch',
  },
  {
    id: 'focus-box',
    group: 'message',
    when: 'idle',
    keys: { alt: true, code: 'KeyM' },
    handled: 'dispatch',
  },
  {
    id: 'record',
    group: 'recording',
    when: 'idle',
    keys: { alt: true, code: 'KeyR' },
    handled: 'dispatch',
  },
  {
    id: 'send-voice',
    group: 'recording',
    when: 'recording',
    keys: { key: 'Enter' },
    handled: 'native',
  },
  {
    id: 'cancel-recording',
    group: 'recording',
    when: 'recording',
    keys: { key: 'Escape' },
    handled: 'dispatch',
  },
  {
    id: 'next-conversation',
    group: 'conversations',
    when: 'idle',
    keys: { alt: true, code: 'ArrowDown' },
    handled: 'dispatch',
  },
  {
    id: 'prev-conversation',
    group: 'conversations',
    when: 'idle',
    keys: { alt: true, code: 'ArrowUp' },
    handled: 'dispatch',
  },
  {
    id: 'help',
    group: 'conversations',
    when: 'always',
    keys: { key: '?' },
    handled: 'dispatch',
  },
  {
    // the flow canvas (49-flow-canvas criterion 8): the board handles it; Backspace too, for a Mac
    id: 'board-delete-arrow',
    group: 'flow',
    when: 'always',
    keys: { key: 'Delete' },
    handled: 'native',
  },
];

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  'message',
  'recording',
  'conversations',
  'flow',
];

export const shortcutLabels = (tr: Translate): Record<ShortcutId, string> => ({
  send: tr('common.send'),
  newline: tr('inbox.newLine'),
  'cancel-reply': tr('inbox.cancelReply'),
  attach: tr('inbox.attachFile'),
  'focus-box': tr('inbox.goToTheMessageBox'),
  record: tr('inbox.recordAudio'),
  'send-voice': tr('inbox.sendAudio'),
  'cancel-recording': tr('inbox.cancelRecording'),
  'next-conversation': tr('inbox.nextConversation'),
  'prev-conversation': tr('inbox.previousConversation'),
  help: tr('inbox.keyboardShortcuts'),
  'board-delete-arrow': tr('inbox.deleteTheSelectedArrow'),
});

export const groupLabels = (tr: Translate): Record<ShortcutGroup, string> => ({
  message: tr('inbox.message'),
  recording: tr('inbox.recording'),
  conversations: tr('common.conversations'),
  flow: tr('common.flow'),
});

export function shortcut(id: ShortcutId): Shortcut {
  const s = SHORTCUTS.find((x) => x.id === id);
  if (!s) throw new Error(`unknown shortcut ${id}`);
  return s;
}

/** Letters a Mac's Option turns into a dead key (accents) on the US/ABC layout: never bound. */
export const MAC_DEAD_KEY_CODES = ['KeyE', 'KeyI', 'KeyN', 'KeyU', 'Backquote'];

export interface KeyEventLike {
  key: string;
  code: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
}

/**
 * The dispatched shortcut an event is, in this state, or null (criteria 16, 17): never with Ctrl
 * or ⌘ (also AltGr, which is Ctrl+Alt on Windows), never a dead key (a Mac accent being typed),
 * never an auto-repeat.
 */
export function matchShortcut(e: KeyEventLike, state: 'idle' | 'recording'): ShortcutId | null {
  if (e.repeat || e.ctrlKey || e.metaKey || e.key === 'Dead') return null;
  for (const s of SHORTCUTS) {
    if (s.handled !== 'dispatch') continue;
    if (s.when !== 'always' && s.when !== state) continue;
    if (!!s.keys.alt !== e.altKey) continue;
    if (s.keys.code) {
      if (e.code !== s.keys.code || !!s.keys.shift !== e.shiftKey) continue;
    } else if (s.keys.key) {
      // "?" needs Shift on most layouts: a produced-key shortcut does not check Shift
      if (e.key !== s.keys.key) continue;
      if (s.keys.key !== '?' && !!s.keys.shift !== e.shiftKey) continue;
    } else continue;
    return s.id;
  }
  return null;
}

/** Where focus is, as far as shortcuts care (criterion 18). */
export type Place = 'box' | 'composer' | 'list' | 'timeline' | 'body' | 'other';

/** Whether a dispatched shortcut may act from here (criteria 18, 19). */
export function shortcutAllowed(id: ShortcutId, place: Place, dialogOpen: boolean): boolean {
  if (dialogOpen || place === 'other') return false;
  // "?" types a question mark in the message box
  if (id === 'help') return place !== 'box';
  return true;
}

/** Whether a send that settles later may take focus back to the box (criterion 5a). */
export function mayRefocus(place: Place): boolean {
  return place === 'box' || place === 'composer' || place === 'body';
}

/** Whether opening a conversation puts the cursor in the box (criterion 4). */
export function focusOnOpen(s: { finePointer: boolean; boxEnabled: boolean }): boolean {
  return s.finePointer && s.boxEnabled;
}

/** What Esc does (criteria 8, 9): the recording first, then a pending reply, else nothing. */
export function escapeAction(s: {
  recording: boolean;
  replying: boolean;
}): 'cancel-recording' | 'cancel-reply' | null {
  if (s.recording) return 'cancel-recording';
  if (s.replying) return 'cancel-reply';
  return null;
}

/** What stays in the box after a send succeeded (criterion 2): only the sent text goes. */
export function remainingText(current: string, sent: string): string {
  if (current === sent) return '';
  if (current.startsWith(sent)) return current.slice(sent.length).replace(/^\s+/, '');
  return current;
}

/**
 * Alt+↑/↓ never throws work away (criterion 13a), nor leaves a send whose failure must still be
 * seen (31-enter-race criterion 4: the box is already empty while it runs).
 */
export function canSwitchConversation(s: {
  text: string;
  hasFile: boolean;
  replying: boolean;
  recording: boolean;
  sending?: boolean;
}): boolean {
  return !s.text.trim() && !s.hasFile && !s.replying && !s.recording && !s.sending;
}

/**
 * The conversation Alt+↓ / Alt+↑ opens, from the list as it is at the key press (criteria 13,
 * 13b): none past either end; with nothing open (or the open one no longer listed) ↓ opens the
 * first.
 */
export function neighbourConversation(
  ids: readonly string[],
  openId: string | null,
  dir: 'next' | 'prev',
): string | null {
  const at = openId ? ids.indexOf(openId) : -1;
  if (at === -1) return dir === 'next' ? (ids[0] ?? null) : null;
  return ids[dir === 'next' ? at + 1 : at - 1] ?? null;
}

export function isMacPlatform(platform: string): boolean {
  return /mac|iphone|ipad|ipod/i.test(platform);
}

function keyName(k: Keys, mac: boolean): string {
  if (k.code) {
    if (k.code.startsWith('Key')) return k.code.slice(3);
    if (k.code === 'ArrowDown') return '↓';
    if (k.code === 'ArrowUp') return '↑';
    return k.code;
  }
  if (k.key === 'Escape') return 'Esc';
  if (k.key === 'Enter') return mac ? '↩ Enter' : 'Enter';
  return k.key ?? '';
}

/** The keycaps a tooltip and the dialog draw: ["⌥", "R"] on a Mac, ["Alt", "R"] elsewhere. */
export function formatKeys(id: ShortcutId, mac: boolean): string[] {
  const k = shortcut(id).keys;
  const caps: string[] = [];
  if (k.alt) caps.push(mac ? '⌥' : 'Alt');
  if (k.shift) caps.push(mac ? '⇧' : 'Shift');
  caps.push(keyName(k, mac));
  return caps;
}

/** The `aria-keyshortcuts` value (criterion 11), in the WAI-ARIA spelling: "Alt+R", "Escape". */
export function ariaKeys(id: ShortcutId): string {
  const k = shortcut(id).keys;
  const parts: string[] = [];
  if (k.alt) parts.push('Alt');
  if (k.shift) parts.push('Shift');
  parts.push(k.code ? (k.code.startsWith('Key') ? k.code.slice(3) : k.code) : (k.key ?? ''));
  return parts.join('+');
}
