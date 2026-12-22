// What may be attached to a message and how each file goes (59-inbox-media-v2 criteria 11-13, 17,
// 18). Pure, so the rules are tested; the sending itself is in `outbox.ts`.

import { UPLOAD_MAX_BYTES } from './format';
import type { Translate } from './i18n';

export type SendAs = 'image' | 'sticker' | 'video' | 'audio' | 'document';

/** Files in one send (criterion 12). */
export const MAX_FILES = 10;
/** The longest caption the api takes; a longer text goes as its own message (criterion 13). */
export const CAPTION_MAX = 1024;

const PICTURES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const baseType = (type: string) => type.split(';')[0]?.trim().toLowerCase() ?? '';

export const isPicture = (type: string): boolean => PICTURES.has(baseType(type));

export const sendAsLabels = (tr: Translate): Record<SendAs, string> => ({
  image: tr('chat.photo'),
  sticker: tr('chat.sticker2'),
  video: tr('chat.video2'),
  audio: tr('chat.audio2'),
  document: tr('common.document'),
});

/** The ways a file may go; the first one is preselected, and a sticker never is (criterion 12). */
export function sendOptions(type: string): SendAs[] {
  const t = baseType(type);
  if (PICTURES.has(t)) return ['image', 'sticker', 'document'];
  if (t.startsWith('video/')) return ['video', 'document'];
  if (t.startsWith('audio/')) return ['audio', 'document'];
  return ['document'];
}

export function defaultSendAs(type: string): SendAs {
  return sendOptions(type)[0] ?? 'document';
}

/** How a file the api could not convert goes next (criterion 11); null for any other refusal. */
export function fallbackFor(code: string | undefined, type: string): SendAs | null {
  if (code === 'unsupported_video') return 'document';
  if (code === 'unsupported_sticker') {
    const t = baseType(type);
    return t === 'image/jpeg' || t === 'image/png' ? 'image' : 'document';
  }
  return null;
}

const TAKES_CAPTION = new Set<SendAs>(['image', 'video', 'document']);

/**
 * Where the text goes (criterion 13): the index of the file that carries it as a caption, or null
 * when it is its own message after the files. A frozen file keeps the caption it already has.
 */
export function captionIndex(
  files: readonly { as: SendAs; frozen: boolean }[],
  text: string,
): number | null {
  if (!text || text.length > CAPTION_MAX) return null;
  const at = files.findIndex((f) => !f.frozen && TAKES_CAPTION.has(f.as));
  return at === -1 ? null : at;
}

/** Splits what was picked, pasted or dropped into what stays and one message about the rest. */
export function acceptFiles<F extends { name: string; size: number }>(
  tr: Translate,
  already: number,
  incoming: readonly F[],
  folders = 0,
): { files: F[]; message: string | null } {
  const files: F[] = [];
  const big: string[] = [];
  const empty: string[] = [];
  const over: string[] = [];
  for (const f of incoming) {
    if (f.size > UPLOAD_MAX_BYTES) big.push(f.name);
    else if (f.size === 0) empty.push(f.name);
    else if (already + files.length >= MAX_FILES) over.push(f.name);
    else files.push(f);
  }
  const parts: string[] = [];
  const say = (names: string[], why: string) => {
    if (names.length) {
      parts.push(
        `${names.length === 1 ? names[0] : tr('chat.namesFiles', { names: names.length })} (${why})`,
      );
    }
  };
  say(big, tr('chat.over16Mb'));
  say(empty, tr('chat.empty'));
  say(over, tr('chat.limitOfMaxfilesFilesAtA', { maxfiles: MAX_FILES }));
  if (folders) {
    parts.push(tr('chat.aFolderChooseTheFilesInside', { folders }));
  }
  const left = big.length + empty.length + over.length + folders;
  return {
    files,
    message: left ? tr('chat.leftOutParts', { left, parts: parts.join('; ') }) : null,
  };
}

/** The part of a `DataTransfer` the rules read, so a test can build one. */
export interface Transfer {
  types: readonly string[];
  files: ArrayLike<File>;
  items: ArrayLike<{
    kind: string;
    webkitGetAsEntry?: () => { isDirectory: boolean } | null;
  }>;
}

export const hasFiles = (t: Pick<Transfer, 'types'> | null): boolean =>
  !!t && Array.from(t.types).includes('Files');

/**
 * Whether a paste attaches the clipboard's files (criterion 17). Word and Excel put the text, its
 * HTML and a picture of it: there the text wins. A copied file carries at most its plain name.
 */
export function pasteAttaches(t: Transfer): boolean {
  if (t.files.length === 0) return false;
  const types = Array.from(t.types);
  return !(types.includes('text/plain') && types.includes('text/html'));
}

/** The files dropped, and how many folders came with them (criterion 18). */
export function droppedFiles(t: Transfer): { files: File[]; folders: number } {
  const all = Array.from(t.files);
  const entries = Array.from(t.items).filter((i) => i.kind === 'file');
  // a folder is listed among the files too; the two lists have the same order
  const isFolder = (i: number) =>
    entries.length === all.length && !!entries[i]?.webkitGetAsEntry?.()?.isDirectory;
  const files = all.filter((_, i) => !isFolder(i));
  return { files, folders: all.length - files.length };
}

/** Why nothing may be attached now (criteria 16-18): `line` is null when it needs no words. */
export function attachBlock(
  tr: Translate,
  s: {
    noteMode: boolean;
    canReply: boolean;
    recording: boolean;
    sending: boolean;
    dialog: boolean;
  },
): { line: string | null } | null {
  if (s.dialog || s.recording || s.sending) return { line: null };
  if (s.noteMode) return { line: tr('chat.anInternalNoteCantCarryFiles') };
  if (!s.canReply) return { line: tr('chat.youCantReplyToThisConversation') };
  return null;
}

/** The line of a running batch (criterion 16). */
export function batchText(tr: Translate, s: { at: number; of: number; waiting: boolean }): string {
  if (s.at > s.of) return tr('chat.sendingTheMessage');
  return tr('chat.sendingAtOfOfValue', {
    at: s.at,
    of: s.of,
    value: s.waiting ? tr('chat.waitingForTheConversion') : '…',
  });
}
