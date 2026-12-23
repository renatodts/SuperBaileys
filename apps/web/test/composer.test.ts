import { describe, expect, it } from 'vitest';
import {
  composerAction,
  composerDisabled,
  composerLabels,
  keepIdAfter,
  type RecorderState,
  restoreText,
  SendIds,
  takeText,
  textToSend,
} from '../lib/composer';
import { type RecorderLike, type StreamLike, VoiceSession } from '../lib/voice';
import { pt } from './tr';

// 10-chat-voice-deals S1: one primary button records, sends the voice note, sends text.

const base = { noteMode: false, text: '', hasFile: false, recorder: 'idle' as RecorderState };

describe('composerAction (criterion 1)', () => {
  it('records with blank text and no file, sends with text or a file', () => {
    expect(composerAction({ ...base, text: '   ' })).toBe('record');
    expect(composerAction({ ...base, text: 'oi' })).toBe('send');
    expect(composerAction({ ...base, hasFile: true })).toBe('send');
  });

  it('sends the voice note while starting or recording', () => {
    expect(composerAction({ ...base, recorder: 'recording' })).toBe('send-voice');
    expect(composerAction({ ...base, recorder: 'starting' })).toBe('send-voice');
  });

  it('never records or sends audio while "Internal note" is on (Must never b)', () => {
    for (const recorder of ['idle', 'starting', 'recording'] as RecorderState[]) {
      for (const text of ['', 'nota']) {
        const a = composerAction({ ...base, noteMode: true, recorder, text });
        expect(a).toBe('note');
      }
    }
  });

  it('labels the button', () => {
    expect(composerLabels(pt).record).toBe('Gravar áudio');
    expect(composerLabels(pt)['send-voice']).toBe('Enviar');
    expect(composerLabels(pt).note).toBe('Salvar nota');
  });
});

describe('composerDisabled (criteria 3a, 8)', () => {
  const d = { busy: false, canReply: true, text: '', recorder: 'idle' as RecorderState };
  it('is disabled while busy or when the attendant may not reply', () => {
    expect(composerDisabled({ ...d, action: 'record', busy: true })).toBe(true);
    expect(composerDisabled({ ...d, action: 'record', canReply: false })).toBe(true);
    expect(composerDisabled({ ...d, action: 'record' })).toBe(false);
  });
  it('lets a note through when the attendant may not reply, once it has text', () => {
    expect(composerDisabled({ ...d, action: 'note', canReply: false, text: 'x' })).toBe(false);
    expect(composerDisabled({ ...d, action: 'note', canReply: false })).toBe(true);
  });
  it('blocks a second press while the microphone opens', () => {
    expect(composerDisabled({ ...d, action: 'send-voice', recorder: 'starting' })).toBe(true);
    expect(composerDisabled({ ...d, action: 'send-voice', recorder: 'recording' })).toBe(false);
  });
});

class FakeStream implements StreamLike {
  stopped = 0;
  getTracks() {
    return [{ stop: () => void this.stopped++ }];
  }
}

class FakeRecorder implements RecorderLike {
  state = 'inactive';
  mimeType = 'audio/ogg';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['voice']) });
    this.onstop?.();
  }
}

function setup(open?: () => Promise<StreamLike>) {
  const streams: FakeStream[] = [];
  const recorders: FakeRecorder[] = [];
  const sent: { size: number; to: string }[] = [];
  const errors: boolean[] = [];
  const s = new VoiceSession(
    {
      open:
        open ??
        (async () => {
          const st = new FakeStream();
          streams.push(st);
          return st;
        }),
      record: () => {
        const r = new FakeRecorder();
        recorders.push(r);
        return r;
      },
      now: () => 0,
    },
    {
      onChange: () => {},
      onError: (e) => errors.push(e),
      onSend: (blob, to) => sent.push({ size: blob.size, to }),
    },
  );
  return { s, streams, recorders, sent, errors };
}

describe('VoiceSession (criteria 3a, 4, 5, 7, 9, 9b)', () => {
  it('sends exactly once to the conversation where recording started', async () => {
    const t = setup();
    await t.s.start('conv-1');
    expect(t.s.state).toBe('recording');
    t.s.finish(true);
    t.s.finish(true);
    expect(t.sent).toEqual([{ size: 5, to: 'conv-1' }]);
    expect(t.streams[0]?.stopped).toBe(1);
    expect(t.s.state).toBe('idle');
  });

  it('sends nothing on "Cancel" and stops the microphone', async () => {
    const t = setup();
    await t.s.start('conv-1');
    t.s.finish(false);
    expect(t.sent).toEqual([]);
    expect(t.streams[0]?.stopped).toBe(1);
  });

  it('opens one microphone on a double press', async () => {
    const t = setup();
    await Promise.all([t.s.start('conv-1'), t.s.start('conv-1')]);
    expect(t.streams).toHaveLength(1);
    expect(t.recorders).toHaveLength(1);
  });

  it('stops a stream that opens after a cancel, and sends nothing', async () => {
    let resolve: (s: StreamLike) => void = () => {};
    const late = new FakeStream();
    const t = setup(() => new Promise((r) => (resolve = r)));
    const p = t.s.start('conv-1');
    expect(t.s.state).toBe('starting');
    t.s.finish(false);
    resolve(late);
    await p;
    expect(late.stopped).toBe(1);
    expect(t.recorders).toHaveLength(0);
    expect(t.s.state).toBe('idle');
  });

  it('stops everything and sends nothing when the conversation closes', async () => {
    const t = setup();
    await t.s.start('conv-1');
    t.s.dispose();
    expect(t.sent).toEqual([]);
    expect(t.streams[0]?.stopped).toBeGreaterThanOrEqual(1);
    await t.s.start('conv-2');
    expect(t.streams).toHaveLength(1);
  });

  it('stops a stream that opens after the conversation closed', async () => {
    let resolve: (s: StreamLike) => void = () => {};
    const late = new FakeStream();
    const t = setup(() => new Promise((r) => (resolve = r)));
    const p = t.s.start('conv-1');
    t.s.dispose();
    resolve(late);
    await p;
    expect(late.stopped).toBe(1);
    expect(t.sent).toEqual([]);
  });

  it('shows "Microphone unavailable" when the microphone is refused', async () => {
    const t = setup(() => Promise.reject(new Error('denied')));
    await t.s.start('conv-1');
    expect(t.errors.at(-1)).toBe(true);
    expect(t.s.state).toBe('idle');
  });
});

describe('textToSend (17-chat-focus-keys review finding 1)', () => {
  it('retries only the failed text, keeping what was typed after it', () => {
    expect(textToSend('probe-ok probe-bom-dia', 'probe-ok')).toEqual({
      text: 'probe-ok',
      retry: true,
    });
    expect(textToSend('probe-ok', 'probe-ok')).toEqual({ text: 'probe-ok', retry: true });
  });

  it('sends the box as a new message when nothing failed or the failed text was edited', () => {
    expect(textToSend('oi', null)).toEqual({ text: 'oi', retry: false });
    expect(textToSend('probe-OK', 'probe-ok')).toEqual({ text: 'probe-OK', retry: false });
  });
});

describe('takeText / restoreText (31-enter-race criteria 1, 2)', () => {
  it('takes the whole box at the press', () => {
    expect(takeText('primeira', null)).toEqual({
      posted: 'primeira',
      retry: false,
      taken: 'primeira',
      rest: '',
    });
  });

  it('a retry takes only the failed text and its separator; the rest stays', () => {
    const t = takeText('retry-ok retry-bom-dia', 'retry-ok');
    expect(t).toEqual({
      posted: 'retry-ok',
      retry: true,
      taken: 'retry-ok ',
      rest: 'retry-bom-dia',
    });
    // a second failure puts back exactly what was there, whatever was typed since
    expect(restoreText(t.taken, t.rest)).toBe('retry-ok retry-bom-dia');
    expect(restoreText(t.taken, `${t.rest}!`)).toBe('retry-ok retry-bom-dia!');
  });

  it('an edited failed text is a new message and leaves whole', () => {
    expect(takeText('retry-ok editado', 'retry-OK')).toMatchObject({
      posted: 'retry-ok editado',
      retry: false,
      rest: '',
    });
  });

  it('a failure puts the taken text in front of what was typed since', () => {
    expect(restoreText('primeira', '')).toBe('primeira');
    expect(restoreText('primeira', 'segunda')).toBe('primeirasegunda');
    expect(restoreText('primeira', ' segunda')).toBe('primeira segunda');
  });
});

// 32-chat-deals-ids S2: each route of the composer keeps its own clientMessageId.
describe('SendIds (criteria 4-7)', () => {
  const ids = () => {
    let n = 0;
    return new SendIds(() => `id-${++n}`);
  };

  it('a text retry after a 5xx reuses its id (4)', () => {
    const s = ids();
    const first = s.text(false);
    s.textDone(true);
    expect(s.text(true)).toBe(first);
  });

  it('an upload after a failed text never carries the text id, and the retry keeps it (5)', () => {
    const s = ids();
    const text = s.text(false);
    s.textDone(true); // 5xx
    const voice = new Blob(['ogg']);
    const up = s.file(voice);
    expect(up).not.toBe(text);
    s.fileDone(voice, false);
    expect(s.text(true)).toBe(text);
    // a second voice note is another message
    expect(s.file(new Blob(['ogg']))).not.toBe(up);
  });

  it('the same attachment after a 5xx or network error keeps its id; another draws a new one (6)', () => {
    const s = ids();
    const a = new Blob(['a']);
    const first = s.file(a);
    s.fileDone(a, true);
    expect(s.file(a)).toBe(first);
    s.fileDone(a, true);
    const b = new Blob(['a']); // same bytes, another attachment
    const other = s.file(b);
    expect(other).not.toBe(first);
  });

  it('a 4xx or a success draws a new id next time (7)', () => {
    const s = ids();
    const t = s.text(false);
    s.textDone(false);
    expect(s.text(true)).not.toBe(t);
    const a = new Blob(['a']);
    const f = s.file(a);
    s.fileDone(a, false);
    expect(s.file(a)).not.toBe(f);
  });

  it('a text given back by a batch of files keeps the id it was sent with (59: 13)', () => {
    const s = ids();
    s.textDone(false);
    s.keepText('from-the-batch');
    expect(s.text(true)).toBe('from-the-batch');
  });

  it('keeps the id after a 5xx or no answer, not after a 4xx', () => {
    expect(keepIdAfter({ status: 503 })).toBe(true);
    expect(keepIdAfter(new TypeError('Failed to fetch'))).toBe(true);
    expect(keepIdAfter({ status: 409 })).toBe(false);
    expect(keepIdAfter({ status: 422 })).toBe(false);
  });
});
