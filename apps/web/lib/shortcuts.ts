// The keyboard shortcut registry (17-chat-focus-keys, `.specs/ui-guidelines.md`). Every shortcut
// the app answers is listed here once: the dispatchers, the tooltips and the "Keyboard shortcuts"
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
  | 'search'
  | 'help'
  | FlowShortcutId;

/** The keys of the flow editor (98-flow-editor-full-page criterion 18, AD-122). */
export type FlowShortcutId =
  | 'flow-select'
  | 'flow-hand'
  | 'flow-pan'
  | 'flow-zoom-in'
  | 'flow-zoom-out'
  | 'flow-fit'
  | 'flow-fit-selection'
  | 'flow-zoom-100'
  | 'flow-minimap'
  | 'flow-add'
  | 'flow-open'
  | 'flow-duplicate'
  | 'flow-copy'
  | 'flow-paste'
  | 'flow-select-all'
  | 'flow-move'
  | 'flow-move-far'
  | 'flow-remove'
  | 'flow-save'
  | 'flow-undo'
  | 'flow-redo'
  | 'flow-test'
  | 'flow-close'
  | 'flow-help';

export type ShortcutGroup =
  'message' | 'recording' | 'conversations' | 'flow-view' | 'flow-blocks' | 'flow-page';

/** The screen a shortcut belongs to: each one answers and lists only its own. */
export type ShortcutScope = 'inbox' | 'editor';

/**
 * When a shortcut is live: `idle` (not recording), `recording`, or `always`. Two shortcuts may
 * share keys only when their states never overlap (Enter sends text when idle and the voice note
 * while recording; Esc cancels the reply when idle and the recording while recording).
 */
export type ShortcutWhen = 'idle' | 'recording' | 'always';

export interface Keys {
  alt?: boolean;
  shift?: boolean;
  /** Ctrl, or ⌘ on a Mac. Only in the flow editor (AD-122). */
  mod?: boolean;
  /**
   * Physical key (`KeyboardEvent.code`): letters and arrows, so ⌥R on a Mac still matches.
   * `Arrow` is any of the four.
   */
  code?: string;
  /** Produced key (`KeyboardEvent.key`): Enter, Escape, "?" (layout-dependent position). */
  key?: string;
}

export interface Shortcut {
  id: ShortcutId;
  group: ShortcutGroup;
  when: ShortcutWhen;
  keys: Keys;
  /** Other keys for the same action, not shown. */
  also?: readonly Keys[];
  /** `inbox` when absent. */
  scope?: ShortcutScope;
  /** Holding the key goes on doing it. */
  repeats?: boolean;
  /**
   * `dispatch`: matched by a document listener through `matchShortcut`; `native`: the element
   * that has focus handles it (the message box's Enter, the focused button's Enter), listed so the
   * tooltip and the dialog show it.
   */
  handled: 'dispatch' | 'native';
}

const editorKey = (
  id: FlowShortcutId,
  group: ShortcutGroup,
  keys: Keys,
  more: Pick<Shortcut, 'also' | 'repeats'> = {},
): Shortcut => ({ id, group, keys, when: 'always', scope: 'editor', handled: 'dispatch', ...more });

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
    id: 'search',
    group: 'conversations',
    when: 'idle',
    keys: { alt: true, code: 'KeyK' },
    handled: 'dispatch',
  },
  {
    id: 'help',
    group: 'conversations',
    when: 'always',
    keys: { key: '?' },
    handled: 'dispatch',
  },
  editorKey('flow-select', 'flow-view', { code: 'KeyV' }),
  editorKey('flow-hand', 'flow-view', { code: 'KeyH' }),
  editorKey('flow-pan', 'flow-view', { code: 'Space' }),
  editorKey('flow-zoom-in', 'flow-view', { key: '+' }, { repeats: true, also: [{ key: '=' }] }),
  editorKey('flow-zoom-out', 'flow-view', { key: '-' }, { repeats: true, also: [{ key: '_' }] }),
  editorKey('flow-zoom-100', 'flow-view', { shift: true, code: 'Digit0' }),
  editorKey('flow-fit', 'flow-view', { shift: true, code: 'Digit1' }),
  editorKey('flow-fit-selection', 'flow-view', { shift: true, code: 'Digit2' }),
  editorKey('flow-minimap', 'flow-view', { code: 'KeyM' }),
  editorKey('flow-add', 'flow-blocks', { code: 'KeyA' }),
  editorKey('flow-open', 'flow-blocks', { key: 'Enter' }),
  editorKey('flow-duplicate', 'flow-blocks', { mod: true, code: 'KeyD' }),
  editorKey('flow-copy', 'flow-blocks', { mod: true, code: 'KeyC' }),
  editorKey('flow-paste', 'flow-blocks', { mod: true, code: 'KeyV' }),
  editorKey('flow-select-all', 'flow-blocks', { mod: true, code: 'KeyA' }),
  editorKey('flow-move', 'flow-blocks', { code: 'Arrow' }, { repeats: true }),
  editorKey('flow-move-far', 'flow-blocks', { shift: true, code: 'Arrow' }, { repeats: true }),
  editorKey('flow-remove', 'flow-blocks', { key: 'Delete' }, { also: [{ key: 'Backspace' }] }),
  editorKey('flow-save', 'flow-page', { mod: true, code: 'KeyS' }),
  editorKey('flow-undo', 'flow-page', { mod: true, code: 'KeyZ' }, { repeats: true }),
  editorKey(
    'flow-redo',
    'flow-page',
    { mod: true, shift: true, code: 'KeyZ' },
    { repeats: true, also: [{ mod: true, code: 'KeyY' }] },
  ),
  editorKey('flow-test', 'flow-page', { code: 'KeyT' }),
  editorKey('flow-close', 'flow-page', { key: 'Escape' }),
  editorKey('flow-help', 'flow-page', { key: '?' }),
];

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  'message',
  'recording',
  'conversations',
  'flow-view',
  'flow-blocks',
  'flow-page',
];

const scopeOf = (s: Shortcut): ShortcutScope => s.scope ?? 'inbox';
/** The shortcuts one screen answers and lists. */
export const shortcutsOf = (scope: ShortcutScope): Shortcut[] =>
  SHORTCUTS.filter((s) => scopeOf(s) === scope);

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
  search: tr('inbox.search'),
  help: tr('inbox.keyboardShortcuts'),
  'flow-select': tr('flow.toolSelect'),
  'flow-hand': tr('flow.toolHand'),
  'flow-pan': tr('flow.holdToMoveAround'),
  'flow-zoom-in': tr('flow.zoomIn'),
  'flow-zoom-out': tr('flow.zoomOut'),
  'flow-fit': tr('flow.fitEverything'),
  'flow-fit-selection': tr('flow.fitSelection'),
  'flow-zoom-100': tr('flow.actualSize'),
  'flow-minimap': tr('flow.minimap'),
  'flow-add': tr('flow.addBlock'),
  'flow-open': tr('flow.openBlock'),
  'flow-duplicate': tr('flow.duplicate'),
  'flow-copy': tr('common.copy'),
  'flow-paste': tr('flow.paste'),
  'flow-select-all': tr('flow.selectAll'),
  'flow-move': tr('flow.moveSelection'),
  'flow-move-far': tr('flow.moveSelectionFar'),
  'flow-remove': tr('flow.remove'),
  'flow-save': tr('common.save'),
  'flow-undo': tr('flow.undo'),
  'flow-redo': tr('flow.redo'),
  'flow-test': tr('common.test'),
  'flow-close': tr('flow.closeOrClear'),
  'flow-help': tr('shell.keyboardShortcuts'),
});

export const groupLabels = (tr: Translate): Record<ShortcutGroup, string> => ({
  message: tr('inbox.message'),
  recording: tr('inbox.recording'),
  conversations: tr('common.conversations'),
  'flow-view': tr('flow.keysView'),
  'flow-blocks': tr('flow.blocks'),
  'flow-page': tr('common.flow'),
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
    if (s.handled !== 'dispatch' || scopeOf(s) !== 'inbox') continue;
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

/** Where the flow editor is when a key is pressed (98-flow-editor-full-page criterion 19). */
export interface EditorPlace {
  /** The canvas is what is on screen: not the settings, nor a proposal of the builder. */
  boardVisible: boolean;
  /**
   * What has focus: the canvas or nothing (`canvas`), a button of the bars or a block (`button`),
   * a panel's own box (`panel`), a control inside it (`control`), or where one types (`field`).
   */
  focus: 'canvas' | 'button' | 'panel' | 'control' | 'field';
  /** A modal dialog is open. */
  modal: boolean;
  /** A menu or a list of blocks is open; a tooltip is not. */
  menu: boolean;
  /** Text of the page is selected: Ctrl/⌘ + C copies it. */
  text: boolean;
}

/** The Latin letter of a press: what it types, or its place on a keyboard of another alphabet. */
const letterOf = (e: KeyEventLike): string =>
  /^[a-z]$/i.test(e.key) ? `Key${e.key.toUpperCase()}` : e.code;

function pressed(e: KeyEventLike, k: Keys): boolean {
  if (!!k.mod !== (e.ctrlKey || e.metaKey)) return false;
  // a produced key ("+", "?") may need Shift on this layout, so Shift says nothing there
  if (k.key) return e.key === k.key && (k.key.length === 1 || !e.shiftKey);
  if (!!k.shift !== e.shiftKey) return false;
  if (k.code === 'Arrow') return e.code.startsWith('Arrow');
  return (k.code?.startsWith('Key') ? letterOf(e) : e.code) === k.code;
}

/**
 * The action a key asks for in the flow editor, or null when it belongs to the browser or to what
 * has focus (criteria 18 and 19): nothing acts while one types, over a dialog or a menu, or when
 * the canvas is not on screen. Saving works from everywhere but a dialog.
 */
export function editorShortcut(e: KeyEventLike, place: EditorPlace): FlowShortcutId | null {
  // Alt types symbols, and AltGr is Ctrl+Alt on Windows
  if (e.altKey || (e.ctrlKey && e.metaKey) || e.key === 'Dead' || place.modal) return null;
  const s = SHORTCUTS.find(
    (x) => scopeOf(x) === 'editor' && [x.keys, ...(x.also ?? [])].some((k) => pressed(e, k)),
  );
  if (!s) return null;
  const id = s.id as FlowShortcutId;
  if (e.repeat && !s.repeats) return null;
  if (id === 'flow-save') return id;
  if (!place.boardVisible || place.menu) return null;
  if (place.focus === 'field' || place.focus === 'control') return null;
  if (place.focus === 'button' && (id === 'flow-open' || id === 'flow-pan')) return null;
  if (id === 'flow-copy' && place.text) return null;
  return id;
}

/** Where focus is, as far as shortcuts care (criterion 18). `search` is the field over the list. */
export type Place = 'search' | 'box' | 'composer' | 'list' | 'timeline' | 'body' | 'other';

/** Whether a dispatched shortcut may act from here (criteria 18, 19). */
export function shortcutAllowed(id: ShortcutId, place: Place, dialogOpen: boolean): boolean {
  if (dialogOpen || place === 'other') return false;
  // in the search only what goes through its results: everything else is typed (123-inbox-search)
  if (place === 'search')
    return id === 'search' || id === 'next-conversation' || id === 'prev-conversation';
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
    if (k.code === 'Arrow') return '← ↑ ↓ →';
    if (k.code.startsWith('Digit')) return k.code.slice(5);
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
  if (k.mod) caps.push(mac ? '⌘' : 'Ctrl');
  if (k.alt) caps.push(mac ? '⌥' : 'Alt');
  if (k.shift) caps.push(mac ? '⇧' : 'Shift');
  caps.push(keyName(k, mac));
  return caps;
}

/** The `aria-keyshortcuts` value (criterion 11), in the WAI-ARIA spelling: "Alt+R", "Escape". */
export function ariaKeys(id: ShortcutId): string {
  const k = shortcut(id).keys;
  if (k.mod) return ['Control', 'Meta'].map((m) => [m, ...ariaRest(k)].join('+')).join(' ');
  return ariaRest(k).join('+');
}

function ariaRest(k: Keys): string[] {
  const parts: string[] = [];
  if (k.alt) parts.push('Alt');
  if (k.shift) parts.push('Shift');
  parts.push(k.code ? k.code.replace(/^(Key|Digit)/, '') : k.key === '+' ? 'Plus' : (k.key ?? ''));
  return parts;
}
