import { type Currency, moneyText } from './currency.js';
import { clip } from './text.js';
import { PHOTO_TOOL, type ToolOutcome, toolArgs } from './tools.js';

// The products of the workspace's store for an AI agent (119-store-product-search, AD-140): the
// search, the text of the tool and the text of the check. Pure. These are the only two texts made of
// a product, and none says how many units there are: only whether the asked quantity is in stock.

/** What a product of the store contract gives here. */
export interface ShopProduct {
  variantId: string;
  name: string;
  variant: string;
  priceCents: number;
  status: 'open' | 'sold_out' | 'off';
  available: number | null;
  description: string | null;
  imageUrl: string | null;
  productUrl: string | null;
}

/** The store as a turn reads it. */
export type ShopLook = () => Promise<
  { ok: true; products: readonly ShopProduct[]; currency: Currency } | { ok: false; code: string }
>;

export const PRODUCTS_FOUND_MAX = 10;
const NAMES_MAX = 20;
const QUANTITY_MAX = 1_000_000;
/** Under `TOOL_RESULT_MAX`, so that the general cut never reaches a price or an address. */
const TEXT_MAX = 7500;
/** The part of the text that is never cut: names, prices and addresses. */
const FIXED_MAX = 6000;
const DESCRIPTION_MAX = 1000;
export const SHOP_LIST_MAX = 6000;

export const ERR_SHOP =
  'erro: a loja não respondeu agora. Não informe preço nem estoque: diga que alguém da equipe vai confirmar.';
export const ERR_QUANTITY = 'erro: argumentos inválidos';

const forSale = (products: readonly ShopProduct[]) => products.filter((p) => p.status !== 'off');

const inStock = (p: ShopProduct, quantity: number): boolean =>
  p.status === 'open' && (p.available === null || p.available >= quantity);

const titleOf = (p: ShopProduct) =>
  (p.variant ? `${p.name} (${p.variant})` : p.name).replace(/\s+/g, ' ');
const priceOf = (p: ShopProduct, currency: Currency) => moneyText(p.priceCents / 100, currency);

// ------------------------------------------------------------------ the search

const STOP = new Set(
  'a o e as os um uma uns umas de do da dos das em no na nos nas por para pra pro com sem que qual quais se ou eu voce voces tem ter quero queria quanto custa preco valor the of and for with do you have'.split(
    ' ',
  ),
);

/** One word for the singular and the plural, the Portuguese irregular one too (`opções`, `opção`). */
const stem = (w: string) =>
  w.length < 4
    ? w
    : w
        .replace(/(?:oes|aes)$/, 'ao')
        .replace(/([rz])es$/, '$1')
        .replace(/([aeou])is$/, '$1l')
        .replace(/ns$/, 'm')
        .replace(/s$/, '');

const wordsOf = (text: string): string[] =>
  (
    text
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  )
    // "100g" and "100 g" are the same size
    .flatMap((w) => w.match(/^(\d+)(\p{L}+)$/u)?.slice(1) ?? [w])
    .map(stem);

const asked = (text: string) => [...new Set(wordsOf(text))].filter((w) => !STOP.has(w));

/** A word somebody is still writing, or a longer form of it. */
const alike = (a: string, b: string) =>
  a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)));

/** The products with their score for the words, best first; a rare word counts more than a common one. */
function rank(products: readonly ShopProduct[], words: readonly string[]) {
  const read = products.map((p) => ({
    p,
    name: wordsOf(p.name),
    variant: wordsOf(p.variant),
    description: wordsOf(p.description ?? ''),
  }));
  const scores = read.map(() => 0);
  for (const w of words) {
    const hits = read.map((r) =>
      r.name.some((x) => alike(x, w))
        ? 3
        : r.variant.some((x) => alike(x, w))
          ? 2
          : // one letter is a size, never a word of a sentence
            w.length > 1 && r.description.some((x) => alike(x, w))
            ? 1
            : 0,
    );
    const found = hits.filter((h) => h > 0).length;
    const weight = Math.log(1 + products.length / Math.max(1, found));
    for (const [i, h] of hits.entries()) scores[i] = (scores[i] ?? 0) + h * weight;
  }
  return read
    .map((r, i) => ({ p: r.p, score: scores[i] ?? 0 }))
    .sort((a, b) => b.score - a.score || Number(inStock(b.p, 1)) - Number(inStock(a.p, 1)));
}

/** What only shares a size or a common word with the best is not what was asked for. */
const MEANT = 0.9;

/**
 * The products for sale that match, and whether each is one the search is about; all of them, in the
 * store's order, without a word to look for.
 */
function matches(products: readonly ShopProduct[], query: string) {
  const words = asked(query);
  const list = forSale(products);
  if (words.length === 0) return list.map((p) => ({ p, meant: true }));
  const ranked = rank(list, words);
  const best = ranked[0]?.score ?? 0;
  // what only shares a common word with the best is noise
  return best === 0
    ? []
    : ranked
        .filter((r) => r.score >= best / 3)
        .map((r) => ({ p: r.p, meant: r.score >= best * MEANT }));
}

export const findProducts = (products: readonly ShopProduct[], query: string): ShopProduct[] =>
  matches(products, query).map((m) => m.p);

// ------------------------------------------------------------------ the tool

/** Whether the stock of a quantity may be told; one quantity above 1 for each product in a turn. */
type StockGate = (p: ShopProduct, quantity: number) => number | null;

function stockGate(): StockGate {
  const told = new Map<string, number>();
  return (p, quantity) => {
    if (quantity === 1) return null;
    const before = told.get(p.variantId);
    if (before === undefined) told.set(p.variantId, quantity);
    return before === undefined || before === quantity ? null : before;
  };
}

function productsText(
  products: readonly ShopProduct[],
  currency: Currency,
  query: string,
  quantity: number,
  gate: StockGate,
): string {
  const sale = forSale(products);
  if (sale.length === 0) return 'A loja não tem produtos à venda agora.';
  const found = matches(products, query);
  if (found.length === 0) {
    const names = [...new Set(sale.map((p) => p.name))];
    const more = names.length > NAMES_MAX ? ` e mais ${names.length - NAMES_MAX}` : '';
    return `Nenhum produto da loja corresponde a essa busca. No catálogo dela: ${names.slice(0, NAMES_MAX).join(', ')}${more}.`;
  }
  const shown: { p: ShopProduct; lines: string[] }[] = [];
  let fixed = 0;
  for (const { p, meant } of found.slice(0, PRODUCTS_FOUND_MAX)) {
    // the others keep their one quantity for the search that is about them
    const wanted = meant ? quantity : 1;
    const lines = (stock: string) => [
      titleOf(p),
      `Preço: ${priceOf(p, currency)}`,
      `Em estoque: ${stock}`,
      ...(p.productUrl ? [`Página: ${p.productUrl}`] : []),
      ...(p.imageUrl ? [`Foto: ${p.imageUrl}`] : []),
    ];
    const size = lines('').join('\n').length + 80;
    if (shown.length > 0 && fixed + size > FIXED_MAX) break;
    const before = gate(p, wanted);
    const stock =
      before === null
        ? `${inStock(p, wanted) ? 'sim' : 'não'} (para ${wanted === 1 ? '1 unidade' : `${wanted} unidades`})`
        : `já respondido para ${before} unidades; não consulte outra quantidade`;
    shown.push({ p, lines: lines(stock) });
    fixed += size;
  }
  const room = Math.min(DESCRIPTION_MAX, Math.floor((TEXT_MAX - fixed) / shown.length) - 20);
  const items = shown.map(({ p, lines }, i) =>
    [
      `${i + 1}. ${lines[0]}`,
      ...lines.slice(1),
      ...(p.description && room > 40 ? [`Descrição: ${clip(p.description, room)}`] : []),
    ].join('\n'),
  );
  const left = found.length - shown.length;
  return [
    'Produtos da loja, com o preço de agora:',
    ...items,
    ...(left > 0 ? [`Há mais ${left} na loja: busque com outras palavras para vê-los.`] : []),
  ].join('\n\n');
}

/** `search_products` of one turn: the caller makes one for each, so that the stock gate holds. */
export function productSearch(look: ShopLook) {
  const gate = stockGate();
  return async (args: Record<string, string>): Promise<ToolOutcome> => {
    const raw = args.quantity?.trim() || '1';
    const quantity = Number(raw);
    if (!/^\d+$/.test(raw) || quantity < 1 || quantity > QUANTITY_MAX) {
      return { content: ERR_QUANTITY, ok: false };
    }
    const r = await look();
    if (!r.ok) return { content: ERR_SHOP, ok: false };
    return {
      content: productsText(r.products, r.currency, args.query ?? '', quantity, gate),
      ok: true,
    };
  };
}

// ------------------------------------------------------------------ the photo (AD-150)

/** Photos one answer may take along. */
export const PHOTOS_PER_ANSWER = 3;

export const ERR_PHOTO_UNKNOWN =
  'erro: esse endereço não é a foto de um produto à venda. Busque o produto com search_products e use o endereço que vier em "Foto".';
export const ERR_PHOTO_LIMIT =
  'erro: esta foto não vai, não cabem mais fotos nesta resposta. Não diga que a enviou.';
export const ERR_PHOTO_FAILED =
  'erro: a foto não foi enviada. Não diga que enviou; se ajudar o cliente, escreva o endereço dela.';

export interface PhotoOptions {
  look: ShopLook;
  /** Makes the photo ready to leave with the answer; false when it could not. Absent in "Test". */
  prepare?: (photo: { url: string; caption: string }) => Promise<boolean>;
  /** How many fit; a group near its limit has less room. */
  max?: number;
}

/** The caption of a photo that several products share, which names none of them. */
const SHARED_PHOTO = 'Foto do produto';

/**
 * `send_product_photo` of one turn: only a photo of what the store sells now, each once. `drop` frees
 * the places of the photos chosen so far, when the check of the answer refused them.
 */
export function productPhotos(o: PhotoOptions) {
  const max = Math.min(PHOTOS_PER_ANSWER, o.max ?? PHOTOS_PER_ANSWER);
  const going = new Set<string>();
  const send = async (args: Record<string, string>): Promise<ToolOutcome> => {
    const url = args.photo?.trim() ?? '';
    const r = await o.look();
    if (!r.ok) return { content: ERR_SHOP, ok: false };
    const [first, ...others] = forSale(r.products).filter((p) => p.imageUrl === url);
    if (!url || !first) return { content: ERR_PHOTO_UNKNOWN, ok: false };
    // one photo for several sizes says nothing of the size
    const caption = clip(
      others.some((p) => p.name !== first.name)
        ? SHARED_PHOTO
        : others.length > 0
          ? first.name.replace(/\s+/g, ' ')
          : titleOf(first),
      CAPTION_MAX,
    );
    if (!going.has(url)) {
      if (going.size >= max) return { content: ERR_PHOTO_LIMIT, ok: false };
      if (o.prepare && !(await o.prepare({ url, caption }))) {
        return { content: ERR_PHOTO_FAILED, ok: false };
      }
      going.add(url);
    }
    const content = `A foto de ${JSON.stringify(caption)} vai para o cliente antes da sua resposta.`;
    return o.prepare
      ? { content, ok: true }
      : { content, ok: true, simulated: true, args: { product: caption, photo: url } };
  };
  return { send, drop: () => going.clear() };
}
const CAPTION_MAX = 200;

/** The photo addresses that the calls of a turn made ready, each once, in order. */
export function photosOfCalls(
  calls: readonly { name: string; arguments: string; ok: boolean }[],
): string[] {
  const urls = calls.flatMap((c) =>
    c.ok && c.name === PHOTO_TOOL ? [toolArgs(c.name, c.arguments)?.photo?.trim() ?? ''] : [],
  );
  return [...new Set(urls)].filter(Boolean);
}

/** The words of an answer that came with photos and nothing else. */
export const photoText = (n: number) => (n > 1 ? 'Aqui estão as fotos.' : 'Aqui está a foto.');

// ------------------------------------------------------------------ the check (AD-137)

/** One line a product for whoever checks an answer, those the `text` names first; null when none is for sale. */
export function shopList(
  products: readonly ShopProduct[],
  currency: Currency,
  text: string,
): string | null {
  const ranked = rank(forSale(products), asked(text));
  const lines: string[] = [];
  let size = 0;
  for (const { p } of ranked) {
    const line = `- ${JSON.stringify(titleOf(p))}: ${priceOf(p, currency)}, pelo menos 1 unidade em estoque: ${inStock(p, 1) ? 'sim' : 'não'}`;
    if (size + line.length + 1 > SHOP_LIST_MAX) break;
    lines.push(line);
    size += line.length + 1;
  }
  if (lines.length === 0) return null;
  const partial = lines.length < ranked.length;
  return `${partial ? '(lista parcial: a loja tem outros produtos)\n' : ''}${lines.join('\n')}`;
}
