import { describe, expect, it } from 'vitest';
import type { SendAs } from '../lib/attachments';
import { inFront, Outbox, type OwnText, type Words } from '../lib/outbox';

// 59-inbox-media-v2 criteria 11, 13-16, 21: the batch, with the requests replaced.

type Call =
  | { file: string; as: SendAs; id: string; caption: string | null; quote: string | null }
  | { text: string; id: string; quote: string | null };

const refused = (status: number, code?: string) => Object.assign(new Error(code), { status, code });
const lost = () => new TypeError('Failed to fetch');

/** An outbox whose n-th request answers with `answers[n]` (an error, or nothing for a success). */
function setup(answers: (unknown | undefined)[] = []) {
  const calls: Call[] = [];
  const waits: number[] = [];
  let clock = 0;
  let n = 0;
  const gates: (() => void)[] = [];
  let hold = false;
  const answer = async () => {
    const err = answers[calls.length - 1];
    if (hold) await new Promise<void>((r) => gates.push(r));
    if (err) throw err;
  };
  const box = new Outbox<string>({
    upload: (_c, file, s) => {
      calls.push({
        file: file.name,
        as: s.as,
        id: s.clientMessageId,
        caption: s.caption?.text ?? null,
        quote: s.quote,
      });
      return answer();
    },
    postText: (_c, t, quote) => {
      calls.push({ text: t.text, id: t.clientMessageId, quote });
      return answer();
    },
    explain: (e) => `erro ${(e as { code?: string }).code ?? 'sem resposta'}`,
    newId: () => `id-${++n}`,
    now: () => clock,
    wait: async (ms) => {
      waits.push(ms);
      clock += ms;
    },
  });
  return { box, calls, waits, answers, gates, holdRequests: () => (hold = true) };
}

const file = (name: string, type: string) => new File(['x'], name, { type });
const JPG = file('a.jpg', 'image/jpeg');
const PDF = file('b.pdf', 'application/pdf');
const MP3 = file('c.mp3', 'audio/mpeg');
const MP4 = file('d.mp4', 'video/mp4');
const words = (text: string): Words => ({
  taken: text,
  picks: [],
  text,
  mentions: [],
  mentionAll: false,
});
const own = (text: string, retry = false): OwnText => ({
  ...words(text),
  posted: text,
  clientMessageId: 'text-id',
  retry,
});
const none = { caption: null, own: null, quote: null };
const names = (b: Outbox<string>) => b.get('c')?.files.map((f) => f.file.name);

describe('a batch', () => {
  it('goes in order, the caption on the first that takes one, the quote on the first (13)', async () => {
    const { box, calls } = setup();
    box.add('c', 'Bia', [MP3, JPG, PDF], null);
    expect(box.carriesText('c', 'oi')).toBe(true);
    await box.start('c', 'Bia', { ...none, caption: words('oi'), quote: 'q' });
    expect(calls).toMatchObject([
      { file: 'c.mp3', as: 'audio', caption: null, quote: 'q' },
      { file: 'a.jpg', as: 'image', caption: 'oi', quote: null },
      { file: 'b.pdf', as: 'document', caption: null, quote: null },
    ]);
    expect(new Set(calls.map((c) => c.id)).size).toBe(3);
    expect(box.get('c')).toMatchObject({ files: [], sending: null, error: null, returned: null });
    expect(box.get('c')?.accepted).toBe(3);
    expect(box.hasWork()).toBe(false);
  });

  it('sends a text of its own after the files (13)', async () => {
    const { box, calls } = setup();
    box.add('c', 'Bia', [MP3], null);
    expect(box.carriesText('c', 'oi')).toBe(false);
    await box.start('c', 'Bia', { ...none, own: own('oi'), quote: 'q' });
    expect(calls).toMatchObject([
      { file: 'c.mp3', quote: 'q' },
      { text: 'oi', id: 'text-id', quote: null },
    ]);
  });

  it('stops at a refusal: the accepted are gone, the caption comes back (14)', async () => {
    const { box, calls } = setup([undefined, refused(409, 'not_owner')]);
    box.add('c', 'Bia', [MP3, JPG, PDF], null);
    await box.start('c', 'Bia', { ...none, caption: words('oi') });
    expect(calls).toHaveLength(2);
    expect(names(box)).toEqual(['a.jpg', 'b.pdf']);
    expect(box.get('c')).toMatchObject({ error: 'erro not_owner', sending: null, unseen: true });
    expect(box.get('c')?.files[0]?.frozen).toBeNull();
    expect(box.takeReturned('c')).toMatchObject({ text: 'oi', retry: null });
    expect(box.takeReturned('c')).toBeNull();
    // the next press is a new message
    await box.start('c', 'Bia', none);
    expect(calls[2]?.id).not.toBe(calls[1]?.id);
  });

  it('a caption for a file after the refused one comes back too, and so does the quote', async () => {
    const { box } = setup([refused(422, 'unsupported_audio')]);
    box.add('c', 'Bia', [MP3, JPG], null);
    await box.start('c', 'Bia', { ...none, caption: words('oi'), quote: 'q' });
    expect(box.takeReturned('c')).toMatchObject({ text: 'oi', quote: 'q' });
  });

  it('freezes a file whose answer was lost and repeats it as it was (15)', async () => {
    const { box, calls } = setup([lost()]);
    box.add('c', 'Bia', [JPG, PDF], null);
    await box.start('c', 'Bia', { ...none, caption: words('oi'), quote: 'q' });
    const frozen = box.get('c')?.files[0];
    expect(frozen?.frozen).toMatchObject({ clientMessageId: calls[0]?.id, quote: 'q' });
    expect(box.takeReturned('c')).toBeNull();
    box.setAs('c', frozen?.key ?? '', 'sticker');
    expect(box.get('c')?.files[0]?.as).toBe('image');
    // text typed since goes with the next file, never over the frozen caption
    await box.start('c', 'Bia', { ...none, caption: words('depois') });
    expect(calls[1]).toEqual(calls[0]);
    expect(calls[2]).toMatchObject({ file: 'b.pdf', caption: 'depois' });
  });

  it('removing a frozen file gives its caption and quote back (15)', async () => {
    const { box } = setup([refused(502)]);
    box.add('c', 'Bia', [JPG], null);
    await box.start('c', 'Bia', { ...none, caption: words('oi'), quote: 'q' });
    box.remove('c', box.get('c')?.files[0]?.key ?? '');
    expect(names(box)).toEqual([]);
    expect(box.takeReturned('c')).toMatchObject({ text: 'oi', quote: 'q' });
  });

  it('a frozen file leaves when the timeline shows its message (15)', async () => {
    const { box, calls } = setup([lost()]);
    box.add('c', 'Bia', [JPG, PDF], null);
    await box.start('c', 'Bia', none);
    box.settle('c', new Set(['other']));
    expect(names(box)).toEqual(['a.jpg', 'b.pdf']);
    box.settle('c', new Set([calls[0]?.id ?? '']));
    expect(names(box)).toEqual(['b.pdf']);
    expect(box.get('c')?.error).toBeNull();
  });

  it('a session that ended does not unfreeze a file that may have gone (15)', async () => {
    const { box, calls } = setup([lost(), refused(401)]);
    box.add('c', 'Bia', [JPG], null);
    await box.start('c', 'Bia', none);
    await box.start('c', 'Bia', none);
    expect(box.get('c')?.files[0]?.frozen?.clientMessageId).toBe(calls[0]?.id);
  });

  it('a text not sent or without an answer keeps its id (13)', async () => {
    const a = setup([undefined, lost()]);
    a.box.add('c', 'Bia', [MP3], null);
    await a.box.start('c', 'Bia', { ...none, own: own('oi') });
    expect(a.box.get('c')?.files).toEqual([]);
    expect(a.box.takeReturned('c')).toMatchObject({
      text: 'oi',
      retry: { text: 'oi', clientMessageId: 'text-id' },
    });
    const b = setup([refused(422, 'unsupported_audio')]);
    b.box.add('c', 'Bia', [MP3], null);
    await b.box.start('c', 'Bia', { ...none, own: own('oi') });
    expect(b.box.takeReturned('c')).toMatchObject({ text: 'oi', retry: null });
    // it had failed before the batch: still the same message
    const c = setup([refused(422, 'unsupported_audio')]);
    c.box.add('c', 'Bia', [MP3], null);
    await c.box.start('c', 'Bia', { ...none, own: own('oi', true) });
    expect(c.box.takeReturned('c')?.retry?.clientMessageId).toBe('text-id');
  });

  it('switches a file that cannot be converted and waits for another press (11)', async () => {
    const { box, calls } = setup([refused(422, 'unsupported_video')]);
    box.add('c', 'Bia', [MP4], null);
    await box.start('c', 'Bia', { ...none, caption: words('oi') });
    expect(calls).toHaveLength(1);
    expect(box.get('c')?.files[0]).toMatchObject({ as: 'document', frozen: null });
    await box.start('c', 'Bia', none);
    expect(calls[1]).toMatchObject({ as: 'document' });
  });

  it('waits for a busy converter with the same id, for 3 minutes at most (16)', async () => {
    const busy = () => refused(503, 'busy');
    const a = setup([busy(), busy()]);
    a.box.add('c', 'Bia', [MP4], null);
    await a.box.start('c', 'Bia', none);
    expect(a.waits).toEqual([10_000, 10_000]);
    expect(new Set(a.calls.map((c) => c.id)).size).toBe(1);
    expect(names(a.box)).toEqual([]);
    const b = setup(Array.from({ length: 50 }, busy));
    b.box.add('c', 'Bia', [MP4], null);
    await b.box.start('c', 'Bia', none);
    expect(b.waits.length).toBe(18);
    expect(b.box.get('c')?.files[0]?.frozen).not.toBeNull();
  });

  it('changes nothing while it runs, and a second start does nothing (16)', async () => {
    const s = setup();
    s.holdRequests();
    s.box.add('c', 'Bia', [JPG, PDF], null);
    const run = s.box.start('c', 'Bia', none);
    expect(s.box.get('c')?.sending).toEqual({ at: 1, of: 2, waiting: false });
    const key = s.box.get('c')?.files[1]?.key ?? '';
    s.box.remove('c', key);
    s.box.setAs('c', key, 'image');
    s.box.add('c', 'Bia', [MP3], null);
    await s.box.start('c', 'Bia', none);
    expect(names(s.box)).toEqual(['a.jpg', 'b.pdf']);
    expect(s.calls).toHaveLength(1);
    s.gates[0]?.();
    await expect.poll(() => s.gates.length).toBe(2);
    expect(s.box.get('c')?.sending?.at).toBe(2);
    s.gates[1]?.();
    await run;
    expect(s.calls).toHaveLength(2);
  });
});

describe('conversations left behind (21)', () => {
  it('each has its own files, and a failure is unseen until opened', async () => {
    const { box } = setup([refused(409, 'not_owner')]);
    box.add('c', 'Bia', [JPG], null);
    box.add('d', 'Caio', [PDF], null);
    await box.start('c', 'Bia', { ...none, caption: words('oi') });
    expect(box.list().map((d) => [d.name, d.unseen, d.files.length])).toEqual([
      ['Bia', true, 1],
      ['Caio', false, 1],
    ]);
    expect(box.hasWork()).toBe(true);
    box.seen('c');
    expect(box.get('c')).toMatchObject({ unseen: false, error: 'erro not_owner' });
  });

  it('text typed beside files is kept, behind what the batch gives back', async () => {
    const s = setup([refused(409, 'not_owner')]);
    s.holdRequests();
    s.box.add('c', 'Bia', [JPG], null);
    const run = s.box.start('c', 'Bia', { ...none, caption: words('legenda') });
    s.box.keepText('c', 'rascunho', []);
    s.gates[0]?.();
    await run;
    expect(s.box.takeReturned('c')?.text).toBe('legenda\nrascunho');
    s.box.keepText('sem-arquivos', 'x', []);
    expect(s.box.get('sem-arquivos')).toBeUndefined();
  });
});

it('a text left behind keeps the id of its failed send, and a new send clears the reason', async () => {
  const { box } = setup([refused(409, 'not_owner')]);
  box.add('c', 'Bia', [JPG], null);
  await box.start('c', 'Bia', none);
  expect(box.get('c')?.error).not.toBeNull();
  box.clearError('c');
  expect(box.get('c')).toMatchObject({ error: null });
  const retry = { text: 'oi', clientMessageId: 'old' };
  box.keepText('c', 'oi', [], retry);
  expect(box.takeReturned('c')).toMatchObject({ text: 'oi', retry });
});

it('puts a returned text on its own line', () => {
  expect(inFront('a', 'b')).toBe('a\nb');
  expect(inFront('a ', 'b')).toBe('a b');
  expect(inFront('a', '')).toBe('a');
  expect(inFront('', 'b')).toBe('b');
});

describe('a conversation joined into another (60-contact-merge criterion 11)', () => {
  it('takes its files and text along, after those already there', () => {
    const { box } = setup();
    box.add('old', 'Ana', [JPG], null);
    box.keepText('old', 'olá', []);
    box.add('new', 'Ana', [PDF], null);
    box.move('old', 'new');
    expect(box.get('old')).toBeUndefined();
    expect(box.get('new')?.files.map((f) => f.file.name)).toEqual(['b.pdf', 'a.jpg']);
    expect(box.takeReturned('new')?.text).toBe('olá');
  });

  it('a running batch stays until it stops', async () => {
    const { box, holdRequests, gates } = setup([refused(404)]);
    holdRequests();
    box.add('old', 'Ana', [JPG], null);
    const run = box.start('old', 'Ana', { caption: null, own: null, quote: null });
    box.move('old', 'new');
    expect(box.get('new')).toBeUndefined();
    await new Promise((r) => setTimeout(r));
    gates[0]?.();
    await run;
    box.move('old', 'new');
    expect(box.get('new')?.files).toHaveLength(1);
  });
});
