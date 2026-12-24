import { randomUUID } from 'node:crypto';
import { type APIRequestContext, request } from '@playwright/test';
import { createDb } from '@superbaileys/db';
import {
  SIM_FEED_KEY,
  SIM_READ_KEY,
  SIM_RECEIVE_SECRET,
  SIM_SEND_SECRET,
  type SimOrder,
  type SimStore,
  sendOrder,
  startSimStore,
} from '@superbaileys/store/sim';
import { DEMO_EMAIL, DEMO_PASSWORD, DEMO_SUPER_EMAIL, type Demo, SHOP } from './data.js';
import { startProvider } from './provider.js';
import { PRODUCTS } from './shop.js';

// What the demo workspace gets through the api, as a person would do it in the panel: the AI provider, the
// agents, the documents, the flows, the online store and its sales.

export interface Ready extends Demo {
  sofaDeal: string;
  flow: string;
  agent: string;
  close: () => Promise<void>;
}

type Call = <T>(method: string, path: string, data?: object) => Promise<T>;

export async function signedIn(baseURL: string, email: string): Promise<[APIRequestContext, Call]> {
  const api = await request.newContext({
    baseURL,
    extraHTTPHeaders: { 'x-sb-csrf': '1', 'x-sb-names': '3' },
  });
  const call: Call = async (method, path, data) => {
    const r = await api.fetch(`/api${path}`, { method, ...(data ? { data } : {}) });
    if (!r.ok()) throw new Error(`${method} ${path}: ${r.status()} ${await r.text()}`);
    return r.status() === 204 ? null : await r.json();
  };
  await call('POST', '/auth/login', { email, password: DEMO_PASSWORD });
  return [api, call];
}

const DOCUMENTS: [title: string, content: string][] = [
  [
    'Shipping and returns',
    'Orders leave our workshop within one working day. Delivery takes 3 to 5 working days.\n\nYou have 30 days to return an item. Returns are free: we send you the label.',
  ],
  [
    'Care guide',
    'Wool: air it out and wash by hand in cold water. Linen: 30 degrees, gentle cycle, hang to dry.\n\nWalnut and oak: wipe with a dry cloth and oil them twice a year.',
  ],
  [
    'Wholesale',
    'Wholesale prices start at 40 units of the same product. Send us the list and the date and we answer with a quote on the same day.',
  ],
];

const flowOf = (demo: Demo, agentId: string) => {
  const department = (name: string) => demo.departments[name] as string;
  return {
    version: 2,
    start: 'welcome',
    steps: {
      welcome: {
        type: 'message',
        text: 'Hi! Welcome to Maple & Pine 🌿',
        next: 'choose',
      },
      choose: {
        type: 'menu',
        text: 'How can we help you today?',
        options: [
          { label: 'Find something for my home', next: 'assistant' },
          { label: 'Where is my order?', next: 'order_number' },
          { label: 'Talk to the team', next: 'team' },
        ],
      },
      assistant: {
        type: 'ai',
        agentId,
        goal: 'Help the customer choose a product and find out how many they want',
        opening: 'Lovely! What are you looking for?',
        routes: [
          {
            name: 'buy',
            when: 'the customer wants to buy',
            fields: [{ name: 'product' }, { name: 'quantity' }],
            next: 'new_deal',
          },
          { name: 'project', when: 'it is for a business or a large order', next: 'team' },
        ],
      },
      new_deal: {
        type: 'deal',
        title: { from: 'text', text: '{{quantity}} x {{product}}' },
        next: 'to_sales',
      },
      to_sales: {
        type: 'department',
        departmentId: department('Sales'),
        text: 'Great choice! Someone from our team will send your payment link.',
      },
      order_number: {
        type: 'question',
        text: 'Sure! What is your order number?',
        save: { to: 'var', name: 'order' },
        next: 'look_up',
      },
      look_up: {
        type: 'http',
        method: 'GET',
        url: 'https://api.example.com/orders/{{order}}',
        save: [{ path: 'status', name: 'order_status' }],
        next: 'tell_status',
        error: 'to_support',
      },
      tell_status: { type: 'end', text: 'Your order {{order}} is {{order_status}}.' },
      to_support: {
        type: 'department',
        departmentId: department('Support'),
        text: 'Let me get someone to check that for you.',
      },
      team: { type: 'handoff', text: 'Of course! Someone will be right with you.' },
    },
  };
};

export async function setUp(baseURL: string, demo: Demo): Promise<Ready> {
  const { workspaceId } = demo;
  const [superApi, asSuper] = await signedIn(baseURL, DEMO_SUPER_EMAIL);
  const [api, call] = await signedIn(baseURL, DEMO_EMAIL);
  const provider = await startProvider();

  // ------------------------------------------------------------------ AI
  await asSuper('POST', '/admin/ai/connections', {
    preset: 'custom',
    name: 'Demo provider',
    baseUrl: provider.baseUrl,
    apiKey: 'demo-key-0000000000000000',
    defaultModel: 'demo-model',
  });
  const { connections } = await asSuper<{ connections: { id: string }[] }>(
    'GET',
    '/admin/ai/connections',
  );
  const connectionId = connections[0]?.id;
  await asSuper('PUT', `/admin/ai/connections/${connectionId}/workspaces/${workspaceId}`, {
    allowed: true,
  });
  for (const [title, content] of DOCUMENTS) {
    await call('POST', '/kb/documents', { workspaceId, title, content });
  }
  const agent = await call<{ id: string }>('POST', '/ai-agents', {
    workspaceId,
    name: 'Shop assistant',
  });
  await call('PATCH', `/ai-agents/${agent.id}`, {
    connectionId,
    model: 'demo-model',
    instructions:
      'You are the assistant of Maple & Pine, a shop of things for the home.\nHelp customers choose, tell prices and stock, and answer questions about shipping and returns.\nBe warm and brief: two sentences at most.\nWhen somebody wants to buy, confirm the product and the quantity.',
    tools: ['read_contact', 'save_field', 'add_tag', 'create_deal', 'internal_note'],
    checkReplies: false,
    crm: { fields: ['city', 'style'], tags: [demo.tags.Gift as string] },
  });

  // ------------------------------------------------------------------ flows
  const flow = demo.flows['Welcome and orders'] as string;
  await call('PATCH', `/bot-agents/${flow}`, { flow: flowOf(demo, agent.id), active: true });
  for (const [name, text] of [
    ['Gift wrapping', 'We wrap any order for free. Tell us what to write on the card.'],
    ['Returns', 'You have 30 days to return an item. I’ll send you the label.'],
  ] as const) {
    await call('PATCH', `/bot-agents/${demo.flows[name]}`, {
      flow: { version: 2, start: 'hello', steps: { hello: { type: 'end', text } } },
      active: true,
    });
  }

  // ------------------------------------------------------------------ the online store
  const sim: SimStore = await startSimStore({
    saleUrl: (id) => `${SHOP}/pay/${id.slice(0, 8)}`,
  });
  sim.state.info.name = 'Maple & Pine Shop';
  sim.state.products = PRODUCTS;
  // the same emails as in the panel, so the store's people are linked by themselves
  sim.state.team = [
    { id: 'person_1', name: 'Emma Clarke', email: DEMO_EMAIL, active: true },
    { id: 'person_2', name: 'Noah Bennett', email: 'noah@example.com', active: true },
  ];
  const store = await call<{ id: string }>('POST', '/stores', {
    workspaceId,
    baseUrl: sim.baseUrl,
    secrets: {
      readKey: SIM_READ_KEY,
      sendSecret: SIM_SEND_SECRET,
      receiveSecret: SIM_RECEIVE_SECRET,
      feedKey: SIM_FEED_KEY,
    },
  });
  await call('POST', `/stores/${store.id}/active`, { active: true });
  await call('POST', `/stores/${store.id}/sending`, { sending: true });

  const tell = async (order: SimOrder) => {
    const r = await sendOrder(`${baseURL}/api/stores/${store.id}/events`, order);
    if (r.status !== 200) throw new Error(`order: ${r.status} ${JSON.stringify(r.body)}`);
  };
  const pick = (...wanted: [n: number, quantity: number][]) =>
    wanted.map(([n, quantity]) => {
      const p = PRODUCTS[n];
      if (!p) throw new Error(`no product ${n}`);
      return { variantId: p.variantId, quantity, seenPriceCents: p.priceCents };
    });
  const sell = async (
    contact: string,
    title: string,
    items: { variantId: string; quantity: number }[],
    more: object = {},
  ) =>
    (
      await call<{ id: string }>('POST', '/deals', {
        contactId: demo.contacts[contact],
        conversationId: demo.conversations[contact] ?? null,
        title,
        items,
        requestId: randomUUID(),
        ...more,
      })
    ).id;
  const sold = async (deal: string) => {
    for (let i = 0; i < 60 && !sim.sales.get(deal); i++) {
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!sim.sales.get(deal)) throw new Error('the store never got the sale');
  };
  const order = (
    number: number,
    [name, whatsapp, email]: [string, string, string],
    items: [n: number, quantity: number][],
    daysAgo: number,
    more: Partial<SimOrder>,
  ) => {
    const lines = items.map(([n, quantity]) => {
      const p = PRODUCTS[n];
      if (!p) throw new Error(`no product ${n}`);
      return {
        variantId: p.variantId,
        name: p.name,
        variant: p.variant,
        quantity,
        priceCents: p.priceCents,
      };
    });
    const itemsCents = lines.reduce((sum, l) => sum + l.quantity * l.priceCents, 0);
    const at = new Date(Date.now() - daysAgo * 86_400_000).toISOString();
    return sim.order({
      number,
      customer: { name, whatsapp, email },
      items: lines,
      itemsCents,
      shippingCents: 1_800,
      totalCents: itemsCents + 1_800,
      payment: 'card',
      createdAt: at,
      paidAt: at,
      status: 'paid',
      stage: 'preparing',
      panelUrl: `${SHOP}/admin/orders/${number}`,
      ...more,
    });
  };

  const orders = [
    order(1043, ['Priya Nair', '12025550127', 'priya@example.com'], [[4, 1]], 5, {
      stage: 'delivered',
    }),
    order(
      1042,
      ['Sofia Marshall', '12025550120', 'sofia@example.com'],
      [
        [2, 2],
        [3, 4],
      ],
      12,
      {
        stage: 'delivered',
      },
    ),
    order(1044, ['Chloe Martin', '12025550129', 'chloe@example.com'], [[7, 1]], 3, {
      stage: 'sent',
      tracking: { carrier: 'Northline', code: 'NL-48213', url: `${SHOP}/track/NL-48213` },
    }),
    order(
      1045,
      ['Grace Kim', '12025550124', 'grace@example.com'],
      [
        [6, 1],
        [2, 1],
      ],
      0,
      {},
    ),
    order(1046, ['Mei Tanaka', '12025550131', 'mei@example.com'], [[6, 3]], 0, {
      status: 'awaiting_payment',
      stage: null,
      paidAt: null,
    }),
  ];
  for (const o of orders) await tell(o);

  // a sale of the team that was paid, and the one Sofia is about to pay
  const paid = await sell('Daniel Okafor', 'Housewarming set', pick([3, 6], [7, 1]), {
    terms: { discountCents: 0, shippingCents: 0, receivedCents: null },
    won: true,
  });
  await sold(paid);
  await tell(Object.assign(sim.pay(paid), { number: 1047 }));
  const sofaDeal = await sell('Sofia Marshall', 'Living room set', pick([0, 2], [1, 1]), {
    terms: { discountCents: 10_000, shippingCents: 0, receivedCents: null },
    fields: { room: 'Living room' },
    stageId: demo.lastStage,
    expectedCloseOn: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
    won: true,
  });
  await sold(sofaDeal);

  // a stack for tests takes only orders marked as tests; the ones of a shop have no such mark
  const owner = createDb(process.env.DATABASE_OWNER_URL as string, { max: 1 });
  await owner.sql`update store_orders set data = data || '{"test": false}'`;
  await owner.close();

  return {
    ...demo,
    sofaDeal,
    flow,
    agent: agent.id,
    close: async () => {
      await Promise.all([api.dispose(), superApi.dispose()]);
      provider.close();
      await sim.close();
    },
  };
}
