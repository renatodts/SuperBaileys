import { describe, expect, it } from 'vitest';
import {
  ERR_PHOTO_FAILED,
  ERR_PHOTO_LIMIT,
  ERR_PHOTO_UNKNOWN,
  ERR_QUANTITY,
  ERR_SHOP,
  findProducts,
  productPhotos,
  productSearch,
  type ShopProduct,
  shopList,
  TOOL_RESULT_MAX,
} from '../src/index.js';

// 119-store-product-search: what an agent finds in the store, what it is told and what the check reads.

const product = (name: string, variant = '', over: Partial<ShopProduct> = {}): ShopProduct => ({
  variantId: `${name}/${variant}`,
  name,
  variant,
  priceCents: 5000,
  status: 'open',
  available: 5,
  description: null,
  imageUrl: null,
  productUrl: null,
  ...over,
});
const CALMA = product('Calma', '100 g', {
  description: 'Vela com aroma de lavanda francesa.',
  imageUrl: 'https://loja.example.com/calma.jpg',
  productUrl: 'https://loja.example.com/velas/calma?tamanho=100-g',
});
const BRISA = product('Brisa', '200 g', { description: 'Vela com aroma de limão.' });
const SHIRTS = [product('Camiseta básica', 'M'), product('Camiseta básica', 'G')];
const OFF = product('Boné', '', { status: 'off' });
const ALL = [BRISA, CALMA, ...SHIRTS, OFF];

const names = (query: string, list = ALL) =>
  findProducts(list, query).map((p) => `${p.name} ${p.variant}`.trim());
const search = (products: ShopProduct[]) =>
  productSearch(async () => ({ ok: true, products, currency: 'BRL' }));

describe('the search (criterion 4)', () => {
  it('ranks by the rare word, whatever the case, accents or plural', () => {
    expect(names('VELAS de Lavanda')[0]).toBe('Calma 100 g');
    expect(names('camisetas g')[0]).toBe('Camiseta básica G');
    expect(names('camiseta basica m')[0]).toBe('Camiseta básica M');
    expect(names('calma 100g')[0]).toBe('Calma 100 g');
    expect(names('quanto custa a limao?')).toEqual(['Brisa 200 g']);
  });

  it.each([
    ['anéis', 'Anel de prata'],
    ['cristais', 'Cristal'],
    ['lençóis', 'Lençol'],
    ['jardins', 'Jardim'],
    ['tons', 'Tom'],
    ['flores', 'Flor'],
    ['camiseta', 'Camisetas'],
  ])('finds "%s" in "%s"', (query, name) => {
    expect(names(query, [product(name), product('Outro')])).toEqual([name]);
  });

  it('lists what is for sale without a query, and never what is off', () => {
    expect(names('')).toEqual([
      'Brisa 200 g',
      'Calma 100 g',
      'Camiseta básica M',
      'Camiseta básica G',
    ]);
    expect(names('boné')).toEqual([]);
  });

  it('puts what is in stock first among equals', () => {
    const list = [product('Vela', 'A', { status: 'sold_out' }), product('Vela', 'B')];
    expect(names('vela', list)).toEqual(['Vela B', 'Vela A']);
  });
});

describe('search_products (criteria 3, 4, 6)', () => {
  it('gives the public data and yes or no for the quantity', async () => {
    expect((await search(ALL)({ query: 'calma', quantity: '5' })).content).toBe(
      [
        'Produtos da loja, com o preço de agora:',
        '',
        '1. Calma (100 g)',
        'Preço: R$ 50,00',
        'Em estoque: sim (para 5 unidades)',
        'Página: https://loja.example.com/velas/calma?tamanho=100-g',
        'Foto: https://loja.example.com/calma.jpg',
        'Descrição: Vela com aroma de lavanda francesa.',
      ].join('\n'),
    );
  });

  it.each<[Partial<ShopProduct>, string, string]>([
    [{ available: 5 }, '6', 'não (para 6 unidades)'],
    [{ available: null }, '900', 'sim (para 900 unidades)'],
    [{ status: 'sold_out', available: null }, '1', 'não (para 1 unidade)'],
    [{ available: 0 }, '', 'não (para 1 unidade)'],
  ])('stock %j for %s', async (over, quantity, said) => {
    const r = await search([product('Calma', '', over)])({ quantity });
    expect(r.content).toContain(`Em estoque: ${said}`);
  });

  it('answers one quantity above 1 for each product in a turn', async () => {
    const run = search([product('Calma', '', { available: 7 }), product('Brisa')]);
    const stock = async (query: string, quantity: string) =>
      /Em estoque: (\S+)/.exec((await run({ query, quantity })).content)?.[1];
    expect(await stock('calma', '1')).toBe('sim');
    expect(await stock('calma', '10')).toBe('não');
    expect(await stock('calma', '7')).toBe('já');
    expect(await stock('calma', '10')).toBe('não');
    expect(await stock('brisa', '3')).toBe('sim');
  });

  it('answers a quantity only for what the search is about, so an order of two products works', async () => {
    const run = search([product('Calma', '100 g'), product('Aconchego', '100 g')]);
    const first = (await run({ query: 'Calma 100 g', quantity: '3' })).content;
    expect(first).toContain('Calma (100 g)\nPreço: R$ 50,00\nEm estoque: sim (para 3 unidades)');
    const second = (await run({ query: 'Aconchego 100 g', quantity: '5' })).content;
    expect(second).toContain(
      'Aconchego (100 g)\nPreço: R$ 50,00\nEm estoque: sim (para 5 unidades)',
    );
  });

  it.each(['0', '-1', '1.5', 'duas', '1000001'])('refuses the quantity %s', async (quantity) => {
    expect(await search(ALL)({ quantity })).toEqual({ content: ERR_QUANTITY, ok: false });
  });

  it('names what is for sale when nothing matches, and says when nothing is', async () => {
    const r = await search(ALL)({ query: 'sabonete' });
    expect(r.content).toContain('No catálogo dela: Brisa, Calma, Camiseta básica.');
    expect((await search([OFF])({})).content).toBe('A loja não tem produtos à venda agora.');
  });

  it('cuts descriptions, never a price or an address, and says how many are left', async () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      product(`Vela ${i}`, 'x'.repeat(200), {
        description: 'y'.repeat(1000),
        productUrl: `https://loja.example.com/${i}/${'z'.repeat(300)}#fim`,
      }),
    );
    const { content } = await search(many)({});
    expect(content.length).toBeLessThan(TOOL_RESULT_MAX);
    const shown = content.match(/^Preço: R\$ 50,00$/gm)?.length ?? 0;
    expect(shown).toBeGreaterThan(5);
    expect(content.match(/#fim$/gm)).toHaveLength(shown);
    expect(content).toContain(`Há mais ${30 - shown} na loja`);
  });

  it('forbids guessing when the store does not answer', async () => {
    const run = productSearch(async () => ({ ok: false, code: 'timeout' }));
    expect(await run({ query: 'calma' })).toEqual({ content: ERR_SHOP, ok: false });
  });
});

describe('send_product_photo (130-send-product-photo criteria 1, 3, 4)', () => {
  const at = (n: number) => `https://loja.example.com/${n}.jpg`;
  const list = [
    ...[1, 2, 3, 4].map((n) => product(`Vela ${n}`, '100 g', { imageUrl: at(n) })),
    product('Camiseta', 'M', { imageUrl: at(5) }),
    product('Camiseta', 'G', { imageUrl: at(5), status: 'sold_out' }),
    // one picture for two products is of neither
    product('Aro', '', { imageUrl: at(7) }),
    product('Base', '', { imageUrl: at(7) }),
    product('Boné', '', { imageUrl: at(6), status: 'off' }),
  ];
  const look = async () => ({ ok: true as const, products: list, currency: 'BRL' as const });

  it('sends only what the store sells, each once, up to the limit', async () => {
    const made: string[] = [];
    const { send, drop } = productPhotos({
      look,
      prepare: async (p) => {
        made.push(p.caption);
        return !p.url.endsWith('/4.jpg');
      },
    });
    expect((await send({ photo: at(6) })).content).toBe(ERR_PHOTO_UNKNOWN);
    expect((await send({ photo: 'https://outro.example.com/1.jpg' })).ok).toBe(false);
    // a photo of several sizes names no size
    expect(await send({ photo: at(5) })).toMatchObject({ ok: true });
    expect((await send({ photo: at(4) })).content).toBe(ERR_PHOTO_FAILED);
    for (const n of [1, 1, 2]) expect((await send({ photo: at(n) })).ok).toBe(true);
    expect((await send({ photo: at(3) })).content).toBe(ERR_PHOTO_LIMIT);
    drop();
    expect((await send({ photo: at(7) })).ok).toBe(true);
    expect(made).toEqual([
      'Camiseta',
      'Vela 4 (100 g)',
      'Vela 1 (100 g)',
      'Vela 2 (100 g)',
      'Foto do produto',
    ]);
  });

  it('a full group takes none, and "Test" says which would go', async () => {
    const full = productPhotos({ look, max: 0, prepare: async () => true }).send;
    expect((await full({ photo: at(1) })).content).toBe(ERR_PHOTO_LIMIT);
    expect(await productPhotos({ look }).send({ photo: at(1) })).toMatchObject({
      ok: true,
      simulated: true,
      args: { product: 'Vela 1 (100 g)', photo: at(1) },
    });
  });
});

describe('the currency of the store (129-store-currency criterion 8)', () => {
  it('is in the price the agent reads and in the one that is checked', async () => {
    const run = productSearch(async () => ({ ok: true, products: [CALMA], currency: 'USD' }));
    expect((await run({ query: 'calma' })).content).toContain('Preço: US$ 50,00');
    expect(shopList([CALMA], 'USD', 'Calma')).toContain('US$ 50,00');
  });
});

describe('the list of the check (criterion 8)', () => {
  it('has a line for each product, those of the answer first, and no number of units', () => {
    const list = shopList(ALL, 'BRL', 'A Calma sai por R$ 45.') ?? '';
    expect(list.split('\n')[0]).toBe(
      '- "Calma (100 g)": R$ 50,00, pelo menos 1 unidade em estoque: sim',
    );
    expect(list.split('\n')).toHaveLength(4);
    expect(shopList([OFF], 'BRL', 'x')).toBeNull();
  });

  it('says when it is partial, with the named product still in', () => {
    const many = Array.from({ length: 400 }, (_, i) => product(`Produto número ${i}`));
    const list = shopList([...many, CALMA], 'BRL', 'A Calma sai por R$ 45.') ?? '';
    expect(list.length).toBeLessThan(6200);
    expect(list).toMatch(/^\(lista parcial/);
    expect(list).toContain('- "Calma (100 g)": R$ 50,00');
  });
});
