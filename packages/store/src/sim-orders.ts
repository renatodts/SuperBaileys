import { signMessage } from './sale.js';
import type { SimSale } from './sim-sales.js';

// The orders of the simulated store (71-store-orders criterion 27): made of a paid sale or bought on the
// site, and told to SuperBaileys signed, as docs/store-contract.md says.

/** Signs what the simulated store sends; never of a real store. */
export const SIM_RECEIVE_SECRET = `whsec_${Buffer.from('simulated-store-receive-secret-01').toString('base64')}`;

/** `data` of `order.changed`. */
export interface SimOrder {
  number: number;
  version: number;
  test: boolean;
  saleId: string | null;
  contactId: string | null;
  status: string;
  stage: string | null;
  createdAt: string;
  paidAt: string | null;
  customer: { name: string | null; whatsapp: string | null; email: string | null };
  items: {
    variantId: string;
    name: string;
    variant: string;
    quantity: number;
    priceCents: number;
  }[];
  /** Left out as a store that does not say it. */
  currency?: string;
  itemsCents: number;
  discountCents: number;
  shippingCents: number;
  totalCents: number;
  payment: string | null;
  delivery: string;
  tracking: { carrier: string; code: string; url: string } | null;
  withdrawalAskedAt: string | null;
  refund: { state: string; cents: number } | null;
  panelUrl: string;
}

/** An order bought on the site, waiting for its payment. */
export function newOrder(number: number, origin: string, over: Partial<SimOrder> = {}): SimOrder {
  return {
    number,
    version: 1,
    test: true,
    saleId: null,
    contactId: null,
    status: 'awaiting_payment',
    stage: null,
    createdAt: new Date().toISOString(),
    paidAt: null,
    customer: { name: 'Marina Site', whatsapp: '5548988887777', email: 'marina@example.com' },
    items: [
      {
        variantId: '33333333-3333-4333-8333-333333333333',
        name: 'Caneca de cerâmica',
        variant: '300 ml',
        quantity: 2,
        priceCents: 4250,
      },
    ],
    itemsCents: 8500,
    discountCents: 0,
    shippingCents: 1500,
    totalCents: 10_000,
    payment: 'pix',
    delivery: 'carrier',
    tracking: null,
    withdrawalAskedAt: null,
    refund: null,
    panelUrl: `${origin}/painel/pedidos/${number}`,
    ...over,
  };
}

/** The order a paid sale became. */
export function orderOfSale(
  s: SimSale,
  names: { variantId: string; name: string; variant: string }[],
  origin: string,
): SimOrder {
  if (!s.paid || s.order === null) throw new Error(`sale ${s.id} is not paid`);
  const { contact, discountCents } = s.paid;
  const items = s.paid.items.map((i) => {
    const p = names.find((x) => x.variantId === i.variantId);
    const priceCents = s.prices.get(i.variantId) ?? 0;
    return { ...i, name: p?.name ?? '', variant: p?.variant ?? '', priceCents };
  });
  const itemsCents = items.reduce((sum, i) => sum + i.quantity * i.priceCents, 0);
  const shippingCents = s.paid.shippingCents ?? 1500;
  return newOrder(s.order, origin, {
    saleId: s.id,
    contactId: contact.id,
    status: 'paid',
    stage: 'paid',
    paidAt: new Date().toISOString(),
    customer: { name: contact.name, whatsapp: contact.whatsapp, email: contact.email },
    items,
    itemsCents,
    discountCents,
    shippingCents,
    totalCents: itemsCents - discountCents + shippingCents,
    payment: s.paid.received ? 'outside' : 'pix',
  });
}

export interface SendOptions {
  /** What a proxy in front of the panel adds. */
  headers?: Record<string, string>;
  secret?: string;
  /** The same id is the same message, sent again. */
  id?: string;
  at?: Date;
  /** When somebody clicked, in the body; the same in every attempt. */
  askedAt?: Date;
  type?: string;
}

/** `data` of `message.requested` as somebody of the store asks it (78-store-messages). */
export const newMessage = (over: Record<string, unknown> = {}) => ({
  requestId: crypto.randomUUID(),
  contact: { id: null, name: 'Marina Site', whatsapp: '5548988887777' },
  text: 'Oi, Marina! O seu pedido já pode ser retirado.',
  purpose: 'pickup',
  saleId: null,
  orderNumber: 5001,
  requestedBy: 'Bia',
  requestedById: 'user_1',
  ...over,
});

/** `data` of `sale.requested` as somebody of the store asks it (79-store-sales). */
export const newSale = (over: Record<string, unknown> = {}) => ({
  requestId: crypto.randomUUID(),
  saleId: null,
  saleVersion: null,
  contact: {
    id: null,
    name: 'Marina Site',
    whatsapp: '5548988887777',
    email: 'marina@site.example',
  },
  items: [{ variantId: '11111111-1111-4111-8111-111111111111', quantity: 1 }],
  discountCents: 0,
  shippingCents: null,
  received: false,
  receivedCents: null,
  requestedBy: 'Bia',
  requestedById: 'user_1',
  ...over,
});

/** Tells `to` (the address on the store page) about an order, or about anything else. */
export async function sendOrder(
  to: string,
  data: unknown,
  o: SendOptions = {},
): Promise<{ status: number; body: unknown }> {
  const at = o.at ?? new Date();
  const id = o.id ?? `evt_${crypto.randomUUID()}`;
  const timestamp = Math.floor(at.getTime() / 1000);
  const body = JSON.stringify({
    type: o.type ?? 'order.changed',
    timestamp: (o.askedAt ?? at).toISOString(),
    data,
  });
  const res = await fetch(to, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'content-type': 'application/json',
      'webhook-id': id,
      'webhook-timestamp': String(timestamp),
      'webhook-signature': signMessage(o.secret ?? SIM_RECEIVE_SECRET, id, timestamp, body),
      ...o.headers,
    },
    body,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
