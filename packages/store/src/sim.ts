import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { StoreInfo, StoreProduct } from './contract.js';

// A simulated store (69-store-products criterion 1): it answers the store contract, so tests and
// development never wait for a real store. `state` changes it while it runs.

export const SIM_READ_KEY = 'simulated-store-read-key';
export const SIM_PATH = '/api/integration';

export interface SimState {
  readKey: string;
  info: StoreInfo;
  products: StoreProduct[];
  /** What goes wrong on every request: nothing, no answer, an error status or a broken body. */
  fault: 'none' | 'silent' | 'garbage' | 'redirect' | number;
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
  },
  {
    variantId: '22222222-2222-4222-8222-222222222222',
    name: 'Camiseta básica',
    variant: 'G',
    priceCents: 6900,
    status: 'open',
    available: 2,
  },
  {
    variantId: '33333333-3333-4333-8333-333333333333',
    name: 'Caneca de cerâmica',
    variant: '300 ml',
    priceCents: 4250,
    status: 'open',
    available: null,
  },
  {
    variantId: '44444444-4444-4444-8444-444444444444',
    name: 'Agenda',
    variant: 'Azul',
    priceCents: 3990,
    status: 'sold_out',
    available: 0,
  },
  {
    variantId: '55555555-5555-4555-8555-555555555555',
    name: 'Boné',
    variant: 'Único',
    priceCents: 5000,
    status: 'off',
    available: 3,
  },
];

export const simState = (): SimState => ({
  readKey: SIM_READ_KEY,
  info: {
    contract: '1',
    name: 'Loja Simulada',
    test: true,
    currency: 'BRL',
    limits: { maxItems: 20, maxQuantity: 10, maxDiscountPercent: 50, linkDays: 30 },
  },
  products: simProducts(),
  fault: 'none',
  delayMs: 0,
});

export interface SimStore {
  /** The address to type in the panel. */
  baseUrl: string;
  state: SimState;
  /** Paths asked, in order. */
  requests: string[];
  reset: () => void;
  close: () => Promise<void>;
}

export async function startSimStore(o: { port?: number } = {}): Promise<SimStore> {
  const sim: Omit<SimStore, 'baseUrl' | 'close'> = {
    state: simState(),
    requests: [],
    reset() {
      sim.state = simState();
      sim.requests.length = 0;
    },
  };
  const server: Server = createServer(async (req, res) => {
    const path = (req.url ?? '').split('?')[0] ?? '';
    sim.requests.push(path);
    // what the store was when it was asked: a test may change it while the answer waits
    const { fault, info, products, readKey, delayMs } = structuredClone(sim.state);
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
    if (req.headers.authorization !== `Bearer ${readKey}`) {
      return send(401, { error: 'unauthorized' });
    }
    if (req.method !== 'GET') return send(405, { error: 'method' });
    if (path === `${SIM_PATH}/info`) return send(200, info);
    if (path === `${SIM_PATH}/products`) return send(200, { products });
    send(404, { error: 'not_found' });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port ?? 0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return Object.assign(sim, {
    baseUrl: `http://127.0.0.1:${port}${SIM_PATH}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  });
}
