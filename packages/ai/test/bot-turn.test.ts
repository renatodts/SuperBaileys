import { HAND_OFF_TEXT } from '@superbaileys/bot-engine';
import { describe, expect, it } from 'vitest';
import {
  type AiClient,
  AiError,
  type BotTurnInput,
  type ChatRequest,
  type ChatResult,
  runBotTurn,
} from '../src/index.js';

// 114-check-before-answer: a turn with its check, against a scripted model (criteria 2 to 6).

type Said = Partial<ChatResult> | Error;
const call = (name: string, args: unknown = {}) => ({
  id: 'c1',
  type: 'function' as const,
  function: { name, arguments: JSON.stringify(args) },
});
const says = (text: string, ...toolCalls: ReturnType<typeof call>[]): Said => ({ text, toolCalls });
const verdict = (...what: string[]) =>
  says('', call('verdict', { problems: what.map((w) => ({ what: w, fix: 'Corrija.' })) }));
const tool = (name: string) => ({
  name,
  description: `about ${name}`,
  parameters: { type: 'object', properties: {} },
});

async function play(
  script: Said[],
  over: Partial<NonNullable<BotTurnInput['check']>> | null = {},
  tools = ['hand_off', 'route_fim', 'calculator', 'create_deal', 'search_knowledge'],
) {
  const asked: ChatRequest[] = [];
  const ran: string[] = [];
  const metered: string[] = [];
  const client = {
    chat: async (_conn: unknown, request: ChatRequest) => {
      // the loop goes on writing in the same list
      asked.push({ ...request, messages: [...request.messages] });
      const next = script.shift();
      if (!next) throw new Error('no more answers');
      if (next instanceof Error) throw next;
      return {
        text: '',
        toolCalls: [],
        finishReason: 'stop',
        promptTokens: 10,
        completionTokens: 5,
        ...next,
      };
    },
  } as unknown as AiClient;
  const r = await runBotTurn({
    client,
    conn: { preset: 'custom', baseUrl: 'http://x', apiKey: 'k', publicOnly: false },
    request: {
      model: 'm',
      messages: [
        { role: 'system', content: 'Você vende fones.' },
        { role: 'user', content: 'quanto custa?' },
      ],
      maxTokens: 100,
      tools: tools.map(tool),
    },
    isFinal: (n) => n === 'hand_off' || n.startsWith('route_'),
    execute: async (c) => {
      ran.push(c.function.name);
      return { content: 'ok', ok: true };
    },
    retryDelayMs: 0,
    ...(over
      ? {
          check: {
            tokensLeft: 1000,
            readOnlyMcp: new Set<string>(),
            onCall: async (u) => {
              metered.push(u.outcome);
            },
            ...over,
          },
        }
      : {}),
  });
  if (r.kind !== 'answer') throw new Error(r.kind);
  return { r, asked, ran, metered };
}
const PRICE = 'Custa R$ 99,00.';

describe('runBotTurn', () => {
  it('reads small talk, or any answer with the switch off, no second time (1, 9)', async () => {
    const talk = await play([says('Oi! Tudo bem?')]);
    expect(talk.asked).toHaveLength(1);
    expect(talk.r.check).toBeUndefined();
    const off = await play([says(PRICE)], null);
    expect([off.asked.length, off.r.answer.text, off.r.check]).toEqual([1, PRICE, undefined]);
  });

  it('gives the reader one call and one tool; an empty list lets the answer go (2, 3)', async () => {
    const queries: string[] = [];
    const { r, asked, metered } = await play([says(`Oi! ${PRICE}`), verdict()], {
      knowledge: async (q) => {
        queries.push(q);
        return 'X2: R$ 99,00';
      },
    });
    expect(r.answer.text).toBe(`Oi! ${PRICE}`);
    expect(r.check).toEqual({ status: 'ok', problems: [] });
    expect(r.checkSpent).toEqual({ calls: 1, tokens: 15 });
    // the turn's own numbers do not grow
    expect([r.calls, r.tokens, metered]).toEqual([1, 15, ['ok']]);
    expect(asked[1]?.tools?.map((t) => t.name)).toEqual(['verdict']);
    expect(queries).toEqual([PRICE]);
    expect(asked[1]?.messages.at(-1)?.content).toContain('X2: R$ 99,00');
  });

  it.each<[string, Said, Partial<NonNullable<BotTurnInput['check']>>]>([
    ['an error', new AiError('ai_timeout'), {}],
    ['plain text', says('Está bom.'), {}],
    ['a failed usage row', verdict(), { onCall: () => Promise.reject(new Error('db')) }],
    ['a failed search', verdict(), { knowledge: () => Promise.reject(new Error('db')) }],
  ])('lets the first answer go after %s (3)', async (_name, second, over) => {
    const { r } = await play([says(PRICE), second], over);
    expect(r.answer.text).toBe(PRICE);
    expect(r.check).toEqual({ status: 'skipped', problems: [], reason: 'failed' });
  });

  it('gives the reader the store of the turn, only when its tool is offered (119 criteria 8, 9)', async () => {
    const product = {
      variantId: 'v',
      name: 'X2',
      variant: '',
      priceCents: 8900,
      status: 'open' as const,
      available: 41,
      description: null,
      imageUrl: null,
      productUrl: null,
    };
    let looks = 0;
    const shop = async () => {
      looks += 1;
      return { ok: true as const, products: [product], currency: 'BRL' as const };
    };
    const seen = async (over: Partial<NonNullable<BotTurnInput['check']>>, tools?: string[]) =>
      String(
        (await play([says(PRICE), verdict()], over, tools)).asked[1]?.messages.at(-1)?.content,
      );
    const tools = ['hand_off', 'search_products'];
    const read = await seen({ shop }, tools);
    expect(read).toContain('"X2": R$ 89,00, pelo menos 1 unidade em estoque: sim');
    expect(read).not.toContain('41');
    expect(looks).toBe(1);
    expect(await seen({ shop })).not.toContain('R$ 89,00');
    expect(looks).toBe(1);
    const down = await seen({ shop: async () => ({ ok: false, code: 'timeout' }) }, tools);
    expect(down).not.toContain('Loja virtual');
  });

  describe('photos of the store (130-send-product-photo)', () => {
    const tools = ['hand_off', 'search_products', 'send_product_photo'];
    const photo = (n: number) => call('send_product_photo', { photo: `https://x/${n}.jpg` });
    const wrong = (is: boolean) =>
      says('', call('verdict', { problems: [{ what: 'Erro.' }], wrong_photo: is }));
    const sent = async (script: Said[]) => {
      const { r, asked } = await play(script, {}, tools);
      return { photos: r.photos, text: r.answer.text, asked };
    };

    it('leave with the answer, and with words of their own when it has none', async () => {
      expect(await sent([says('', photo(1), photo(1), photo(2)), says('Olha só!')])).toMatchObject({
        photos: ['https://x/1.jpg', 'https://x/2.jpg'],
        text: 'Olha só!',
      });
      expect(await sent([says('', photo(1)), says(''), says('')])).toMatchObject({
        photos: ['https://x/1.jpg'],
        text: 'Aqui está a foto.',
      });
    });

    it('stay through a correction, unless the photo is the wrong one or a person takes over', async () => {
      const first = [says('', photo(1)), says(PRICE)];
      const stays = await sent([...first, wrong(false), says('Fica R$ 89,00.')]);
      expect(stays.photos).toEqual(['https://x/1.jpg']);
      const other = await sent([...first, wrong(true), says('', photo(2)), says('Esta aqui.')]);
      expect(other.photos).toEqual(['https://x/2.jpg']);
      expect(other.asked[3]?.messages.at(-1)?.content).toContain('não vão mais');
      // keeping the text keeps no refused photo, nor words that show one
      const kept = await sent([...first, wrong(true), says('', photo(2)), says('MANTER')]);
      expect(kept).toMatchObject({ photos: ['https://x/2.jpg'], text: PRICE });
      const shows = says('Segue a foto! Custa R$ 99,00.');
      const none = await sent([says('', photo(1)), shows, wrong(true), says('MANTER')]);
      expect(none).toMatchObject({ photos: [], text: HAND_OFF_TEXT });
      expect((await sent([...first, wrong(false), new Error('boom')])).photos).toEqual([]);
    });
  });

  it('checks nothing once the month is nearly spent (6)', async () => {
    const { r, asked } = await play([says(PRICE)], { tokensLeft: 15 });
    expect(asked).toHaveLength(1);
    expect(r.check).toEqual({ status: 'skipped', problems: [], reason: 'limit' });
  });

  it('corrects once, looking things up, never writing again (4)', async () => {
    const { r, asked, ran } = await play([
      says('', call('create_deal')),
      says(PRICE, call('route_fim')),
      verdict('Preço sem fonte.'),
      says('', call('create_deal'), call('calculator')),
      says('Vou confirmar o valor.'),
    ]);
    expect(ran).toEqual(['create_deal', 'calculator']);
    expect(r.check).toEqual({ status: 'fixed', problems: ['Preço sem fonte.'], first: PRICE });
    expect(r.answer.text).toBe('Vou confirmar o valor.');
    // a write that was refused is not told as used
    expect(r.tools.map((t) => t.name)).toEqual(['create_deal', 'calculator']);
    // the route it had chosen stands
    expect(r.answer.toolCalls.map((c) => c.function.name)).toEqual(['route_fim']);
    const fix = asked[3];
    expect(fix?.tools?.map((t) => t.name)).toEqual([
      'hand_off',
      'route_fim',
      'calculator',
      'search_knowledge',
    ]);
    expect(fix?.messages.slice(-2).map((m) => m.role)).toEqual(['assistant', 'user']);
    // no call is left without its result, which providers refuse
    expect(fix?.messages.at(-2)).not.toHaveProperty('tool_calls');
    expect(fix?.messages.at(-1)?.content).toContain('create_deal');
  });

  it('a route chosen again takes the corrected values (review 5)', async () => {
    const { r, asked } = await play([
      says(PRICE, call('route_fim', { valor: '99' })),
      verdict('O preço é 150.'),
      says('Fica R$ 150,00.', call('route_fim', { valor: '150' })),
    ]);
    expect(asked[1]?.messages.at(-1)?.content).toContain('99');
    expect(r.answer.toolCalls[0]?.function.arguments).toBe('{"valor":"150"}');
  });

  it('the agent may keep its answer, or hand over with no text (4)', async () => {
    const kept = await play([says(PRICE), verdict('Preço sem fonte.'), says('MANTER')]);
    expect(kept.r.answer.text).toBe(PRICE);
    expect(kept.r.check).toEqual({ status: 'kept', problems: ['Preço sem fonte.'] });
    const over = await play([says(PRICE), verdict('Preço sem fonte.'), says('', call('hand_off'))]);
    expect(over.r.answer.text).toBe(HAND_OFF_TEXT);
    expect(over.r.check?.status).toBe('fixed');
  });

  it.each<[string, Said[]]>([
    ['fails', [new AiError('ai_provider_error'), new AiError('ai_provider_error')]],
    ['breaks', [new Error('boom')]],
    ['says nothing', [says('')]],
    ['talks about the notice', [says('Recebi o aviso interno.')]],
  ])('never sends the wrong answer when the correction %s (5)', async (_name, last) => {
    const { r } = await play([says(PRICE), verdict('Preço sem fonte.'), ...last]);
    expect(r.answer.text).toBe(HAND_OFF_TEXT);
    expect(r.answer.toolCalls[0]?.function.name).toBe('hand_off');
    expect(r.answer.toolCalls[0]?.function.arguments).toContain('Preço sem fonte.');
    expect(r.check).toMatchObject({ status: 'handed_off', first: PRICE });
  });

  it('a turn that is no longer current spends nothing more (plan review)', async () => {
    const gone = await play([says(PRICE)], { current: async () => false });
    expect(gone.asked).toHaveLength(1);
    let n = 0;
    const later = await play([says(PRICE), verdict('x')], { current: async () => ++n === 1 });
    expect(later.asked).toHaveLength(2);
  });
});
