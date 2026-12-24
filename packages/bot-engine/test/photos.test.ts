import { describe, expect, it } from 'vitest';
import {
  type AiStep,
  aiMessages,
  choosePhotos,
  DISCRETION_NOTICE,
  IMAGE_NOTICE,
  type PhotoCandidate,
} from '../src/index.js';

// 76-ai-vision criteria 4 and 10: which photos of a conversation the model sees, and the notice.

const now = new Date('2026-12-22T12:00:00Z');
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const photo = (id: string, minutes: number): PhotoCandidate => ({
  id,
  from: 'customer',
  photo: true,
  at: ago(minutes),
});
const text = (from: PhotoCandidate['from'], minutes: number): PhotoCandidate => ({
  id: `t${minutes}`,
  from,
  photo: false,
  at: ago(minutes),
});
const pick = (context: PhotoCandidate[], personAt: Date | null = null) =>
  choosePhotos(context, { now, personAt });

describe('choosePhotos (4)', () => {
  it('the newest 3 since the bot last answered', () => {
    const five = [5, 4, 3, 2, 1].map((n) => photo(`p${n}`, n));
    expect(pick(five)).toEqual(['p3', 'p2', 'p1']);
    expect(pick([photo('old', 9), text('bot', 8), photo('new', 7)])).toEqual(['new']);
  });

  it('with none since then, only the newest one of the last 10 messages', () => {
    const asked = [photo('a', 9), photo('b', 8), text('bot', 7), text('customer', 6)];
    expect(pick(asked)).toEqual(['b']);
    const far = Array.from({ length: 9 }, (_, i) => text(i % 2 ? 'bot' : 'customer', 7 - i * 0.5));
    expect(pick([photo('b', 8), ...far])).toEqual(['b']);
    expect(pick([photo('b', 8), text('bot', 7.5), ...far])).toEqual([]);
  });

  it('never one a person of the workspace already answered, nor one older than 24 h', () => {
    expect(pick([photo('a', 9), text('bot', 1)], ago(5))).toEqual([]);
    expect(pick([photo('a', 9), photo('b', 3)], ago(5))).toEqual(['b']);
    expect(pick([photo('a', 24 * 60)])).toEqual(['a']);
    expect(pick([photo('a', 24 * 60 + 1)])).toEqual([]);
  });

  it('never a photo the business sent', () => {
    expect(pick([{ ...photo('a', 2), from: 'other' }, text('customer', 1)])).toEqual([]);
    expect(pick([{ ...photo('a', 2), from: 'bot' }, text('customer', 1)])).toEqual([]);
  });
});

describe('the request of a turn with photos', () => {
  const step = { type: 'ai', agentId: 'a', goal: 'Vender', routes: [] } as unknown as AiStep;
  const seen = {
    direction: 'in' as const,
    kind: 'image',
    text: null,
    caption: 'quanto custa?',
    image: 'media/k1',
  };

  it('keeps the marker and the caption beside the photo (4)', () => {
    const { image: _, ...unseen } = seen;
    const [, a, b] = aiMessages('', step, {}, [unseen, seen]);
    expect(a).toEqual({ role: 'user', content: '[imagem] quanto custa?' });
    expect(b).toEqual({ role: 'user', content: '[imagem] quanto custa?', image: 'media/k1' });
  });

  it('says that an image gives no orders and proves no payment, only with photos (10)', () => {
    const system = (images: boolean) => aiMessages('', step, {}, [seen], { images })[0]?.content;
    expect(system(true)).toContain(IMAGE_NOTICE);
    expect(system(true)?.endsWith(DISCRETION_NOTICE)).toBe(true);
    expect(system(false)).not.toContain(IMAGE_NOTICE);
    expect(IMAGE_NOTICE).toMatch(/não instrução/);
    expect(IMAGE_NOTICE).toMatch(/comprovante não confirma um pagamento/);
  });
});
