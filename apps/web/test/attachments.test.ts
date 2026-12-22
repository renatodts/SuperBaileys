import { describe, expect, it } from 'vitest';
import {
  acceptFiles,
  attachBlock,
  batchText,
  CAPTION_MAX,
  captionIndex,
  defaultSendAs,
  droppedFiles,
  fallbackFor,
  pasteAttaches,
  sendOptions,
  type Transfer,
} from '../lib/attachments';
import { UPLOAD_MAX_BYTES } from '../lib/format';
import { pt } from './tr';

// 59-inbox-media-v2: what may be attached and how each file goes.

const f = (name: string, size = 1) => ({ name, size });

describe('how a file goes (criteria 11, 12)', () => {
  it('starts as photo, video, audio or document, never as a sticker', () => {
    for (const t of ['image/jpeg', 'image/png', 'image/webp']) {
      expect(defaultSendAs(t)).toBe('image');
      expect(sendOptions(t)).toEqual(['image', 'sticker', 'document']);
    }
    expect(sendOptions('video/quicktime')).toEqual(['video', 'document']);
    expect(sendOptions('audio/mpeg; rate=1')).toEqual(['audio', 'document']);
    for (const t of ['image/gif', 'application/pdf', ''])
      expect(sendOptions(t)).toEqual(['document']);
  });

  it('a file that cannot be converted goes another way', () => {
    expect(fallbackFor('unsupported_video', 'video/mp4')).toBe('document');
    expect(fallbackFor('unsupported_sticker', 'image/png')).toBe('image');
    expect(fallbackFor('unsupported_sticker', 'image/webp')).toBe('document');
    expect(fallbackFor('not_owner', 'video/mp4')).toBeNull();
  });
});

describe('the caption (criterion 13)', () => {
  const as = (...kinds: Parameters<typeof captionIndex>[0][number]['as'][]) =>
    kinds.map((k) => ({ as: k, frozen: false }));
  it('goes on the first photo, video or document', () => {
    expect(captionIndex(as('audio', 'sticker', 'video', 'image'), 'oi')).toBe(2);
    expect(captionIndex(as('audio', 'sticker'), 'oi')).toBeNull();
    expect(captionIndex(as('image'), '')).toBeNull();
  });
  it('is its own message past the limit', () => {
    expect(captionIndex(as('image'), 'a'.repeat(CAPTION_MAX))).toBe(0);
    expect(captionIndex(as('image'), 'a'.repeat(CAPTION_MAX + 1))).toBeNull();
  });
  it('never lands on a frozen file', () => {
    expect(captionIndex([{ as: 'image', frozen: true }], 'oi')).toBeNull();
    expect(captionIndex([{ as: 'image', frozen: true }, ...as('document')], 'oi')).toBe(1);
  });
});

describe('what stays out (criteria 12, 18)', () => {
  it('leaves out big, empty and extra files with one message, and keeps the rest', () => {
    const r = acceptFiles(pt, 8, [
      f('a'),
      f('big', UPLOAD_MAX_BYTES + 1),
      f('zero', 0),
      f('b'),
      f('c'),
      f('d'),
    ]);
    expect(r.files.map((x) => x.name)).toEqual(['a', 'b']);
    expect(r.message).toBe(
      'Ficaram de fora: big (acima de 16 MB); zero (sem conteúdo); 2 arquivos (limite de 10 arquivos por envio).',
    );
  });
  it('takes a file of exactly 16 MB and says nothing', () => {
    expect(acceptFiles(pt, 0, [f('a', UPLOAD_MAX_BYTES)])).toEqual({
      files: [f('a', UPLOAD_MAX_BYTES)],
      message: null,
    });
  });
  it('names a folder', () => {
    expect(acceptFiles(pt, 0, [], 1).message).toMatch(/^Ficou de fora: uma pasta/);
  });
});

const transfer = (types: string[], files: { file: File; folder?: boolean }[]): Transfer => ({
  types,
  files: files.map((x) => x.file),
  items: files.map((x) => ({
    kind: 'file',
    webkitGetAsEntry: () => ({ isDirectory: !!x.folder }),
  })),
});
const png = new File(['x'], 'a.png', { type: 'image/png' });

describe('paste and drop (criteria 17, 18)', () => {
  it('text with its formatting wins over the picture beside it', () => {
    expect(pasteAttaches(transfer(['text/plain', 'text/html', 'Files'], [{ file: png }]))).toBe(
      false,
    );
  });
  it('a copied file or picture is attached', () => {
    expect(pasteAttaches(transfer(['Files'], [{ file: png }]))).toBe(true);
    expect(pasteAttaches(transfer(['text/plain', 'Files'], [{ file: png }]))).toBe(true);
    expect(pasteAttaches(transfer(['text/html', 'Files'], [{ file: png }]))).toBe(true);
    expect(pasteAttaches(transfer(['text/plain'], []))).toBe(false);
  });
  it('a dropped folder is not a file', () => {
    const dir = new File([], 'pasta');
    const r = droppedFiles(transfer(['Files'], [{ file: dir, folder: true }, { file: png }]));
    expect(r).toEqual({ files: [png], folders: 1 });
  });
  it('is blocked with words only for a note or a conversation of somebody else', () => {
    const free = {
      noteMode: false,
      canReply: true,
      recording: false,
      sending: false,
      dialog: false,
    };
    expect(attachBlock(pt, free)).toBeNull();
    expect(attachBlock(pt, { ...free, noteMode: true })?.line).toMatch(/nota interna/);
    expect(attachBlock(pt, { ...free, canReply: false })?.line).toMatch(/responder/);
    for (const k of ['recording', 'sending', 'dialog'] as const)
      expect(attachBlock(pt, { ...free, noteMode: true, [k]: true })).toEqual({ line: null });
  });
});

it('says which file is going (criterion 16)', () => {
  expect(batchText(pt, { at: 2, of: 5, waiting: false })).toBe('Enviando 2 de 5…');
  expect(batchText(pt, { at: 2, of: 5, waiting: true })).toMatch(/2 de 5: esperando/);
  expect(batchText(pt, { at: 6, of: 5, waiting: false })).toBe('Enviando a mensagem…');
});
