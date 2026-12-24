import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { StoreInfo, StoreProduct } from './contract.js';
import { verifyMessage } from './sale.js';
import { applyContactEvent, readFeed, type SimContact } from './sim-contacts.js';
import {
  newMessage,
  newOrder,
  newSale,
  orderOfSale,
  type SimOrder,
  sendOrder,
} from './sim-orders.js';
import {
  applySaleEvent,
  EVENT_BODY_MAX,
  type SimEvent,
  type SimSale,
  simSaleView,
} from './sim-sales.js';

export { SIM_FEED_KEY, type SimContact } from './sim-contacts.js';
export { newMessage, newSale, SIM_RECEIVE_SECRET, type SimOrder, sendOrder } from './sim-orders.js';

// A simulated store (69-store-products criterion 1): it answers the store contract, so tests and
// development never wait for a real store. `state` changes it while it runs.

export const SIM_READ_KEY = 'simulated-store-read-key';
/** Checks what SuperBaileys sends; only of the simulated store, never of a real one. */
export const SIM_SEND_SECRET = `whsec_${Buffer.from('simulated-store-send-secret-0001').toString('base64')}`;
export const SIM_PATH = '/api/integration';
/** Orders in one answer: contract. */
const ORDERS_PAGE = 100;

export interface SimPerson {
  id: string;
  name: string;
  email: string | null;
  active: boolean;
}

export interface SimState {
  readKey: string;
  /** Signs what the store receives. */
  sendSecret: string;
  info: StoreInfo;
  products: StoreProduct[];
  /** Null: a store that has no such list. */
  team: SimPerson[] | null;
  /** What goes wrong on every request: nothing, no answer, an error status or a broken body. */
  fault: 'none' | 'silent' | 'garbage' | 'redirect' | number;
  /** The same, for the events of one sale or contact only, by its id. */
  saleFaults: Record<string, 'silent' | 'garbage' | number>;
  /** The same, for what became of the messages it asked for. */
  messageFault: number | null;
  /** Waits this long before each answer. */
  delayMs: number;
}

export const simProducts = (): StoreProduct[] => [
  {
    variantId: '11111111-1111-4111-8111-111111111111',
    name: 'Camiseta básica',
    variant: 'M',
    priceCents: 6500,
    status: 'open',
    available: 12,
    description: 'Algodão, corte reto.',
    imageUrl: 'https://loja.example.com/fotos/camiseta-basica.jpg',
    productUrl: 'https://loja.example.com/p/camiseta-basica?tamanho=m',
  },
  {
    variantId: '22222222-2222-4222-8222-222222222222',
    name: 'Camiseta básica',
    variant: 'G',
    priceCents: 6900,
    status: 'open',
    available: 2,
    description: 'Algodão, corte reto.',
    imageUrl: 'https://loja.example.com/fotos/camiseta-basica.jpg',
    productUrl: 'https://loja.example.com/p/camiseta-basica?tamanho=g',
  },
  {
    variantId: '33333333-3333-4333-8333-333333333333',
    name: 'Caneca de cerâmica',
    variant: '300 ml',
    priceCents: 4250,
    status: 'open',
    available: null,
    description: 'Vai ao micro-ondas.',
    imageUrl: 'https://loja.example.com/fotos/caneca.jpg',
    productUrl: 'https://loja.example.com/p/caneca',
  },
  {
    variantId: '44444444-4444-4444-8444-444444444444',
    name: 'Agenda',
    variant: 'Azul',
    priceCents: 3990,
    status: 'sold_out',
    available: 0,
    description: null,
    imageUrl: null,
    productUrl: null,
  },
  {
    variantId: '55555555-5555-4555-8555-555555555555',
    name: 'Boné',
    variant: 'Único',
    priceCents: 5000,
    status: 'off',
    available: 3,
    description: null,
    imageUrl: null,
    productUrl: null,
  },
];

/** The first is who asks for the sales of `newSale`. */
export const simTeam = (): SimPerson[] => [
  { id: 'user_1', name: 'Bia', email: 'bia@loja.example.com', active: true },
  { id: 'user_2', name: 'Caio Prado', email: 'caio@loja.example.com', active: true },
  { id: 'user_3', name: 'Dora Lins', email: 'dora@loja.example.com', active: false },
];

export const simState = (): SimState => ({
  readKey: SIM_READ_KEY,
  sendSecret: SIM_SEND_SECRET,
  info: {
    contract: '1',
    name: 'Loja Simulada',
    test: true,
    currency: 'BRL',
    limits: { maxItems: 20, maxQuantity: 10, maxDiscountPercent: 50, linkDays: 30 },
  },
  products: simProducts(),
  team: simTeam(),
  fault: 'none',
  saleFaults: {},
  messageFault: null,
  delayMs: 0,
});

export interface SimStore {
  /** The address to type in the panel. */
  baseUrl: string;
  state: SimState;
  /** Paths asked, in order. */
  requests: string[];
  /** Events with a good signature, in order, repeated ones too. */
  events: SimEvent[];
  sales: Map<string, SimSale>;
  contacts: Map<string, SimContact>;
  /** What became of each message it asked for, by `requestId`. */
  messages: Map<string, { status: string; error?: string }>;
  /** Where the store's own reading of the changes stopped. */
  after: string | null;
  /** Reads what changed since then, and applies it; how many entries there were. */
  readChanges: (address: string, key: string) => Promise<number>;
  /** The customer pays the sale: it becomes an order. */
  pay: (id: string) => SimOrder;
  /** An order bought on the site; with the number of one there is, its next version. */
  order: (over?: Partial<SimOrder>) => SimOrder;
  /** By number, the newest version of each. */
  orders: Map<number, SimOrder>;
  /** When each order last changed, by number: the points of `/orders`. */
  changed: Map<number, number>;
  /** The sale's link runs out. */
  expire: (id: string) => void;
  reset: () => void;
  close: () => Promise<void>;
}

async function bodyOf(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size <= EVENT_BODY_MAX) chunks.push(chunk as Buffer);
  }
  return size > EVENT_BODY_MAX ? null : Buffer.concat(chunks).toString('utf8');
}

/**
 * `notify` is where orders are told, for development: opening a sale's link pays it, `/buy` buys
 * on the site `/message` asks for a WhatsApp message and `/sell` for a sale. `saleUrl` is another
 * address for the purchase links, for the pictures of the demo.
 */
export async function startSimStore(
  o: { port?: number; notify?: string | undefined; saleUrl?: (id: string) => string } = {},
): Promise<SimStore> {
  let origin = '';
  const sim: Omit<SimStore, 'baseUrl' | 'close'> = {
    state: simState(),
    requests: [],
    events: [],
    sales: new Map(),
    contacts: new Map(),
    messages: new Map(),
    after: null,
    async readChanges(address, key) {
      let n = 0;
      sim.after = await readFeed(address, key, sim.after, (change) => {
        n += 1;
        apply({ ...change, messageId: '' } as SimEvent, sim.state, origin);
      });
      return n;
    },
    orders: new Map(),
    changed: new Map(),
    order(over = {}) {
      const old = over.number === undefined ? undefined : sim.orders.get(over.number);
      const next = old
        ? { ...old, version: old.version + 1, ...over }
        : newOrder(over.number ?? 5001 + sim.orders.size, origin, over);
      sim.orders.set(next.number, next);
      sim.changed.set(next.number, Math.max(0, ...sim.changed.values()) + 1);
      return next;
    },
    pay(id) {
      const s = sim.sales.get(id);
      if (!s?.terms) throw new Error(`no sale ${id}`);
      Object.assign(s, { order: 1000 + sim.sales.size, paid: s.terms, paying: false });
      if (s.waiting) Object.assign(s, { terms: s.waiting, accepted: s.version, waiting: null });
      return sim.order(orderOfSale(s, sim.state.products, origin));
    },
    expire(id) {
      const s = sim.sales.get(id);
      if (!s) throw new Error(`no sale ${id}`);
      s.expiresAt = 0;
    },
    reset() {
      sim.state = simState();
      sim.requests.length = 0;
      sim.events.length = 0;
      sim.sales.clear();
      sim.contacts.clear();
      sim.messages.clear();
      sim.after = null;
      sim.orders.clear();
      sim.changed.clear();
    },
  };
  /** `sent` wins over `failed`, in whatever order they come. */
  const applyMessage = (d: { requestId?: unknown; status?: unknown; error?: string }) => {
    if (typeof d?.requestId !== 'string')
      return [400, { error: 'invalid', field: 'data.requestId' }];
    if (d.status !== 'sent' && d.status !== 'failed') {
      return [400, { error: 'invalid', field: 'data.status' }];
    }
    if (sim.messages.get(d.requestId)?.status === 'sent') return [200, { applied: false }];
    sim.messages.set(d.requestId, { status: d.status, ...(d.error ? { error: d.error } : {}) });
    return [200, { applied: true }];
  };
  const apply = (event: SimEvent, s: Pick<SimState, 'info' | 'products'>, at: string) =>
    event.type?.startsWith('contact.')
      ? applyContactEvent(sim.contacts, event)
      : applySaleEvent(sim.sales, event, {
          info: s.info,
          products: s.products,
          origin: at,
          nowMs: Date.now(),
          saleUrl: o.saleUrl,
        });
  /** The orders that changed after a point, oldest change first. */
  const ordersAfter = (after: string | null): [number, unknown] => {
    if (after !== null && !/^\d{1,15}$/.test(after)) return [400, { error: 'invalid_after' }];
    const page = [...sim.changed]
      .filter(([, at]) => at > Number(after ?? 0))
      .sort((a, b) => a[1] - b[1])
      .slice(0, ORDERS_PAGE);
    return [
      200,
      {
        orders: page.map(([number]) => sim.orders.get(number)),
        next: String(page.at(-1)?.[1] ?? after ?? 0),
      },
    ];
  };
  const server: Server = createServer(async (req, res) => {
    const path = (req.url ?? '').split('?')[0] ?? '';
    sim.requests.push(path);
    // what the store was when it was asked: a test may change it while the answer waits
    const { fault, info, products, team, readKey, sendSecret, saleFaults, delayMs } =
      structuredClone(sim.state);
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    if (fault === 'silent') return;
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    if (fault === 'redirect') {
      res.writeHead(302, { location: '/other' }).end();
      return;
    }
    if (fault === 'garbage') return send(200, '<html>not json</html>');
    if (typeof fault === 'number') return send(fault, { error: 'simulated' });
    if (path === `${SIM_PATH}/events` && req.method === 'POST') {
      const body = await bodyOf(req);
      if (body === null) return send(413, { error: 'too_large' });
      const header = (name: string) => String(req.headers[name] ?? '');
      const signed = verifyMessage(
        sendSecret,
        {
          id: header('webhook-id'),
          timestamp: header('webhook-timestamp'),
          signature: header('webhook-signature'),
        },
        body,
        Date.now(),
      );
      if (!signed) return send(401, { error: 'signature' });
      const event = { ...JSON.parse(body), messageId: header('webhook-id') } as SimEvent;
      sim.events.push(event);
      const wrong = saleFaults[event.data?.id];
      if (event.type === 'message.changed') {
        if (sim.state.messageFault) return send(sim.state.messageFault, { error: 'simulated' });
        const [status, answer] = applyMessage(event.data as unknown as { requestId?: unknown });
        return send(status as number, answer);
      }
      if (wrong === 'silent') return;
      if (wrong === 'garbage') return send(200, '<html>not json</html>');
      if (typeof wrong === 'number') return send(wrong, { error: 'simulated' });
      return send(...apply(event, { info, products }, `http://${req.headers.host}`));
    }
    const bought = o.notify && req.method === 'GET' && /^\/(venda\/([^/]+)|buy)$/.exec(path);
    if (o.notify && bought) {
      const id = bought[2] && decodeURIComponent(bought[2]);
      if (id && !sim.sales.has(id)) return send(404, { error: 'not_found' });
      const order = id ? sim.pay(id) : sim.order({ status: 'paid', stage: 'paid' });
      return send(200, { paid: order.number, told: await sendOrder(o.notify, order) });
    }
    if (o.notify && req.method === 'GET' && path === '/message') {
      // `?to=<number>&text=<text>`: what a click in the store's panel asks
      const q = new URL(req.url ?? '', origin).searchParams;
      const contact = { id: null, name: q.get('name'), whatsapp: q.get('to') };
      const message = newMessage({ contact, ...(q.get('text') ? { text: q.get('text') } : {}) });
      const answer = await sendOrder(o.notify, message, { type: 'message.requested' });
      return send(200, { requestId: message.requestId, answer });
    }
    if (o.notify && req.method === 'GET' && path === '/sell') {
      // `?to=<number>&name=<name>&email=<address>`: a sale somebody registers in the store's panel;
      // with `sale=<id>&version=<n>` it changes that one, and with `lost=<id>` it gives one up
      const q = new URL(req.url ?? '', origin).searchParams;
      const [lost, saleId] = [q.get('lost'), q.get('sale')];
      const asked = newSale({
        contact: { id: null, name: q.get('name'), whatsapp: q.get('to'), email: q.get('email') },
        ...(saleId ? { saleId, saleVersion: Number(q.get('version')) } : {}),
        discountCents: Number(q.get('discount') ?? 0),
      });
      const { requestId, requestedBy } = asked;
      const answer = lost
        ? await sendOrder(
            o.notify,
            { requestId, requestedBy, saleId: lost },
            { type: 'sale.loss_requested' },
          )
        : await sendOrder(o.notify, asked, { type: 'sale.requested' });
      return send(200, { requestId, answer });
    }
    if (req.headers.authorization !== `Bearer ${readKey}`) {
      return send(401, { error: 'unauthorized' });
    }
    if (req.method !== 'GET') return send(405, { error: 'method' });
    if (path === `${SIM_PATH}/info`) return send(200, info);
    if (path === `${SIM_PATH}/products`) return send(200, { products });
    if (path === `${SIM_PATH}/team` && team) return send(200, { people: team });
    if (path === `${SIM_PATH}/orders`) {
      return send(...ordersAfter(new URL(req.url ?? '', origin).searchParams.get('after')));
    }
    const sale = path.startsWith(`${SIM_PATH}/sales/`)
      ? sim.sales.get(decodeURIComponent(path.slice(`${SIM_PATH}/sales/`.length)))
      : undefined;
    if (sale) return send(200, simSaleView(sale, products, Date.now()));
    send(404, { error: 'not_found' });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port ?? 0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${port}`;
  return Object.assign(sim, {
    baseUrl: `${origin}${SIM_PATH}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  });
}
