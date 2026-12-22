import {
  cleanText,
  pollText,
  SPECIAL_MAX_BYTES,
  storable,
  type WaMenu,
  type WaMenuAction,
  type WaSpecial,
  waSpecialSchema,
  withOptions,
} from '@superbaileys/shared';
import type { proto } from 'baileys';

// Special messages (62-special-messages, AD-081): menus, answers to menus, polls, events, products
// and contact cards, turned into an equivalent text plus the structure the bubble draws. Everything
// here comes from whoever wrote to the number: strings are cleaned and cut, JSON never throws.

type Msg = proto.IMessage;
type Json = Record<string, unknown>;

export interface SpecialContent {
  /** Absent when only the phone may show the message. */
  text?: string | undefined;
  special?: WaSpecial | undefined;
  /** The file in a menu's header: the message takes its kind, and the text is its caption. */
  file?: Pick<Msg, 'imageMessage' | 'videoMessage' | 'documentMessage'> | undefined;
  contextInfo?: proto.IContextInfo | null | undefined;
}

const LABEL_MAX = 300;
const BODY_MAX = 4096;
const VALUE_MAX = 2000;
const ACTIONS_MAX = 30;
const ROWS_MAX = 100;

const label = (v: unknown) => cleanText(v, LABEL_MAX);
const some = (v: string) => v || undefined;
const clean = <T extends object>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function json(v: unknown): Json {
  if (typeof v !== 'string') return {};
  try {
    const parsed: unknown = JSON.parse(v);
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

const toNumber = (v: unknown): number => Number(String(v ?? ''));

/** The structure when it is valid and not huge; the text goes on without it (criterion 9). */
function checked(special: WaSpecial): WaSpecial | undefined {
  const parsed = waSpecialSchema.safeParse(special);
  if (!parsed.success) return undefined;
  return Buffer.byteLength(JSON.stringify(parsed.data)) <= SPECIAL_MAX_BYTES
    ? parsed.data
    : undefined;
}

/** The code of a "copy code" address of an authentication template, or null. */
export function codeOfUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (!/^(www\.)?whatsapp\.com$/i.test(u.hostname) || !/^\/otp\/code\/?$/i.test(u.pathname)) {
      return null;
    }
    return cleanText(u.searchParams.get('code')?.replace(/^otp/i, ''), LABEL_MAX) || null;
  } catch {
    return null;
  }
}

function urlAction(text: unknown, url: unknown): WaMenuAction[] {
  const value = cleanText(url, VALUE_MAX);
  if (!value && !label(text)) return [];
  const code = codeOfUrl(value);
  return [
    code
      ? { type: 'copy', text: label(text) || 'Copiar código', value: code }
      : { type: 'url', text: label(text) || label(value), ...(value ? { value } : {}) },
  ];
}

const callAction = (text: unknown, phone: unknown): WaMenuAction => ({
  type: 'call',
  text: label(text) || 'Ligar',
  ...(label(phone) ? { value: label(phone) } : {}),
});

const reply = (text: unknown): WaMenuAction[] =>
  label(text) ? [{ type: 'reply', text: label(text) }] : [];

type Section = NonNullable<WaMenu['sections']>[number];

function sectionsOf(sections: unknown[]): Section[] {
  let left = ROWS_MAX;
  const out: Section[] = [];
  for (const s of sections.slice(0, ACTIONS_MAX)) {
    if (!isObject(s)) continue;
    const rows = list(s.rows)
      .filter(isObject)
      .map((r) => clean({ title: label(r.title), description: some(label(r.description)) }))
      .filter((r) => r.title)
      .slice(0, left);
    left -= rows.length;
    if (rows.length) out.push(clean({ title: some(label(s.title)), rows }));
  }
  return out;
}

/** Pix keys and codes of a payment button (criterion 3): only copied, never paid here. */
function pixActions(p: Json): WaMenuAction[] {
  return list(p.payment_settings).flatMap((s): WaMenuAction[] => {
    if (!isObject(s)) return [];
    const key = isObject(s.pix_static_code) ? cleanText(s.pix_static_code.key, LABEL_MAX) : '';
    const code = isObject(s.pix_dynamic_code) ? cleanText(s.pix_dynamic_code.code, VALUE_MAX) : '';
    return [
      ...(key ? [{ type: 'copy' as const, text: 'Chave Pix', value: key }] : []),
      ...(code ? [{ type: 'copy' as const, text: 'Código Pix', value: code }] : []),
    ];
  });
}

/** The buttons of a native flow: options, and the lists that `single_select` opens. */
function nativeFlow(flow: proto.Message.InteractiveMessage.INativeFlowMessage | null | undefined) {
  const actions: WaMenuAction[] = [];
  const sections: unknown[] = [];
  let menuLabel = '';
  for (const b of flow?.buttons ?? []) {
    const p = json(b.buttonParamsJson);
    const text = p.display_text;
    switch (b.name) {
      case 'cta_url':
        actions.push(...urlAction(text, p.url));
        break;
      case 'cta_call':
        actions.push(callAction(text, p.phone_number));
        break;
      case 'cta_copy': {
        const code = cleanText(p.copy_code, VALUE_MAX);
        if (code) actions.push({ type: 'copy', text: label(text) || 'Copiar código', value: code });
        break;
      }
      case 'single_select':
        menuLabel ||= label(p.title);
        sections.push(...list(p.sections));
        break;
      default:
        actions.push(...pixActions(p), ...reply(text));
    }
  }
  return { actions, sections: sectionsOf(sections), menuLabel };
}

type Card = NonNullable<WaMenu['cards']>[number];

const card = (title: unknown, body: unknown, footer: unknown, actions: WaMenuAction[]): Card =>
  clean({
    title: some(label(title)),
    body: some(cleanText(body, BODY_MAX)),
    footer: some(label(footer)),
    actions: actions.length ? actions.slice(0, ACTIONS_MAX) : undefined,
  });

const actionLine = (a: WaMenuAction) =>
  a.type !== 'reply' && a.value ? `- ${a.text}: ${a.value}` : `- ${a.text}`;

/** A menu's text and structure; null when it holds nothing to read. */
function menu(
  c: Card,
  more: { menuLabel?: string; sections?: Section[]; cards?: Card[] } = {},
): Pick<SpecialContent, 'text' | 'special'> {
  const sections = more.sections ?? [];
  const cards = more.cards ?? [];
  const options = [
    ...(c.actions ?? []).map(actionLine),
    ...sections.flatMap((s) => [
      ...(s.title ? [`${s.title}:`] : []),
      ...s.rows.map((r) => `- ${r.title}${r.description ? ` (${r.description})` : ''}`),
    ]),
    ...cards.flatMap((k) => [
      ...[k.title, k.body].filter((t): t is string => !!t),
      ...(k.actions ?? []).map(actionLine),
    ]),
  ];
  const text = withOptions([c.title, c.body, c.footer], options);
  const special = checked(
    clean({
      type: 'menu' as const,
      ...c,
      menuLabel: some(more.menuLabel ?? ''),
      sections: sections.length ? sections : undefined,
      cards: cards.length ? cards : undefined,
    }),
  );
  return { text: some(text), special: text ? special : undefined };
}

type Header = {
  imageMessage?: proto.Message.IImageMessage | null;
  videoMessage?: proto.Message.IVideoMessage | null;
  documentMessage?: proto.Message.IDocumentMessage | null;
};
function fileOf(h: Header | null | undefined): SpecialContent['file'] {
  if (h?.imageMessage) return { imageMessage: h.imageMessage };
  if (h?.videoMessage) return { videoMessage: h.videoMessage };
  if (h?.documentMessage) return { documentMessage: h.documentMessage };
  return undefined;
}

function interactive(m: proto.Message.IInteractiveMessage): SpecialContent {
  const flow = nativeFlow(m.nativeFlowMessage);
  const cards = (m.carouselMessage?.cards ?? [])
    .slice(0, 10)
    .map((k) =>
      card(k.header?.title, k.body?.text, k.footer?.text, nativeFlow(k.nativeFlowMessage).actions),
    );
  const title = [label(m.header?.title), label(m.header?.subtitle)].filter(Boolean).join('\n');
  return {
    ...menu(card(title, m.body?.text, m.footer?.text, flow.actions), { ...flow, cards }),
    file: fileOf(m.header),
    contextInfo: m.contextInfo,
  };
}

const PHONE_ONLY: SpecialContent = { special: { type: 'phone_only' } };

function template(m: proto.Message.ITemplateMessage): SpecialContent {
  const t = m.hydratedTemplate ?? m.hydratedFourRowTemplate;
  if (!t) {
    return m.interactiveMessageTemplate
      ? { ...interactive(m.interactiveMessageTemplate), contextInfo: m.contextInfo }
      : {};
  }
  // The sender keeps it on the phone, as WhatsApp does with sign-in codes (criterion 5).
  if (m.hydratedTemplate?.maskLinkedDevices || m.hydratedFourRowTemplate?.maskLinkedDevices) {
    return { ...PHONE_ONLY, contextInfo: m.contextInfo };
  }
  const actions = [...(t.hydratedButtons ?? [])]
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .flatMap((b): WaMenuAction[] => {
      if (b.urlButton) return urlAction(b.urlButton.displayText, b.urlButton.url);
      if (b.callButton) return [callAction(b.callButton.displayText, b.callButton.phoneNumber)];
      return reply(b.quickReplyButton?.displayText);
    });
  return {
    ...menu(card(t.hydratedTitleText, t.hydratedContentText, t.hydratedFooterText, actions)),
    file: fileOf(t),
    contextInfo: m.contextInfo,
  };
}

/** The names and phones of a contact card; `waid` is the WhatsApp number behind a TEL line. */
export function phonesOfVcard(vcard: unknown): string[] {
  if (typeof vcard !== 'string') return [];
  const lines = vcard
    .slice(0, 100_000)
    .replace(/\r?\n[ \t]/g, '')
    .split(/\r?\n/);
  const out = new Set<string>();
  for (const line of lines) {
    const m = /^(?:item\d+\.)?TEL([^:]*):(.*)$/i.exec(line);
    if (!m) continue;
    const waid = /waid=(\d{8,15})/i.exec(m[1] ?? '')?.[1];
    const phone = label(m[2]?.replace(/^tel:/i, '')) || (waid ? `+${waid}` : '');
    if (phone) out.add(phone);
  }
  return [...out].slice(0, 5);
}

function contacts(m: Msg): SpecialContent {
  const many = m.contactsArrayMessage;
  const cards = many ? (many.contacts ?? []) : m.contactMessage ? [m.contactMessage] : [];
  const people = cards
    .slice(0, 20)
    .map((c) => ({ name: label(c.displayName) || 'Contato', phones: phonesOfVcard(c.vcard) }));
  const text = people.map((p) => [p.name, p.phones.join(', ')].filter(Boolean).join(': '));
  return {
    text: some(withOptions([], text) || label(many?.displayName)),
    special: people.length ? checked({ type: 'contacts', contacts: people }) : undefined,
    contextInfo: (many ?? m.contactMessage)?.contextInfo,
  };
}

function poll(m: proto.Message.IPollCreationMessage): SpecialContent {
  const p = {
    question: label(m.name),
    options: (m.options ?? [])
      // not trimmed: a vote names its option by the hash of the exact text
      .map((o) => storable(o.optionName ?? '').slice(0, LABEL_MAX))
      .filter((o) => o.trim())
      .slice(0, 20),
  };
  return {
    text: pollText(p),
    special: checked({ type: 'poll', ...p, multiple: m.selectableOptionsCount !== 1 }),
    contextInfo: m.contextInfo,
  };
}

/** Seconds of WhatsApp as an ISO date, or undefined when they are not one. */
function dateOf(seconds: unknown): string | undefined {
  const n = toNumber(seconds);
  const d = new Date(n * 1000);
  return n > 0 && !Number.isNaN(d.getTime()) && d.getUTCFullYear() < 10_000
    ? d.toISOString()
    : undefined;
}

/** The product shows money and dates in Brazil's format and time zone. */
const when = (iso: string) =>
  new Date(iso).toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'short',
    timeStyle: 'short',
  });

function money(amount1000: unknown, currency: unknown): string {
  const n = toNumber(amount1000) / 1000;
  if (!(n > 0) || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) return '';
  return n.toLocaleString('pt-BR', { style: 'currency', currency });
}

function event(m: proto.Message.IEventMessage): SpecialContent {
  const place = [label(m.location?.name), label(m.location?.address)].filter(Boolean).join(', ');
  const e = clean({
    type: 'event' as const,
    name: label(m.name),
    description: some(cleanText(m.description, BODY_MAX)),
    place: some(label(place)),
    startsAt: dateOf(m.startTime),
    endsAt: dateOf(m.endTime),
    link: some(cleanText(m.joinLink, VALUE_MAX)),
    canceled: m.isCanceled ? true : undefined,
  });
  return {
    text: withOptions(
      [`Evento${e.canceled ? ' cancelado' : ''}: ${e.name}`, e.description],
      [e.startsAt && `Início: ${when(e.startsAt)}`, e.place && `Local: ${e.place}`, e.link].filter(
        (l): l is string => !!l,
      ),
    ),
    special: checked(e),
    contextInfo: m.contextInfo,
  };
}

function nativeFlowReply(m: proto.Message.IInteractiveResponseMessage): SpecialContent {
  const p = json(m.nativeFlowResponseMessage?.paramsJson);
  const text = [m.body?.text, p.title, p.display_text].map(label).find(Boolean);
  const description = label(p.description);
  return {
    text,
    special: text && description ? { type: 'choice', description } : undefined,
    contextInfo: m.contextInfo,
  };
}

/** Reads a special content type; null when the type is not one. */
export function readSpecial(type: string, m: Msg): SpecialContent | null {
  switch (type) {
    case 'buttonsMessage': {
      const b = m.buttonsMessage ?? {};
      const actions = (b.buttons ?? []).flatMap((x) =>
        x.nativeFlowInfo?.name
          ? nativeFlow({
              buttons: [
                { name: x.nativeFlowInfo.name, buttonParamsJson: x.nativeFlowInfo.paramsJson },
              ],
            }).actions
          : reply(x.buttonText?.displayText),
      );
      return {
        ...menu(card(b.text, b.contentText, b.footerText, actions)),
        file: fileOf(b),
        contextInfo: b.contextInfo,
      };
    }
    case 'listMessage': {
      const l = m.listMessage ?? {};
      return {
        ...menu(card(l.title, l.description, l.footerText, []), {
          menuLabel: label(l.buttonText),
          sections: sectionsOf(l.sections ?? []),
        }),
        contextInfo: l.contextInfo,
      };
    }
    case 'templateMessage':
      return template(m.templateMessage ?? {});
    case 'highlyStructuredMessage':
      return template(m.highlyStructuredMessage?.hydratedHsm ?? {});
    case 'interactiveMessage':
      return interactive(m.interactiveMessage ?? {});
    case 'buttonsResponseMessage':
      return {
        text: some(label(m.buttonsResponseMessage?.selectedDisplayText)),
        contextInfo: m.buttonsResponseMessage?.contextInfo,
      };
    case 'templateButtonReplyMessage':
      return {
        text: some(label(m.templateButtonReplyMessage?.selectedDisplayText)),
        contextInfo: m.templateButtonReplyMessage?.contextInfo,
      };
    case 'listResponseMessage': {
      const r = m.listResponseMessage ?? {};
      const description = label(r.description);
      return {
        text: some(label(r.title)),
        special: r.title && description ? { type: 'choice', description } : undefined,
        contextInfo: r.contextInfo,
      };
    }
    case 'interactiveResponseMessage':
      return nativeFlowReply(m.interactiveResponseMessage ?? {});
    case 'pollCreationMessage':
    case 'pollCreationMessageV2':
    case 'pollCreationMessageV3':
    case 'pollCreationMessageV5':
    case 'pollCreationMessageV6':
      return poll(m[type] ?? {});
    case 'eventMessage':
      return event(m.eventMessage ?? {});
    case 'contactMessage':
    case 'contactsArrayMessage':
      return contacts(m);
    case 'productMessage': {
      const p = m.productMessage?.product ?? {};
      const price = money(p.priceAmount1000, p.currencyCode);
      return {
        text: withOptions(
          [`Produto: ${label(p.title)}`, cleanText(p.description, BODY_MAX)],
          [price && `Preço: ${price}`, cleanText(p.url, 1000)].filter(Boolean),
        ),
        file: fileOf({ imageMessage: p.productImage ?? null }),
        contextInfo: m.productMessage?.contextInfo,
      };
    }
    case 'orderMessage': {
      const o = m.orderMessage ?? {};
      const total = money(o.totalAmount1000, o.totalCurrencyCode);
      return {
        text: withOptions(
          [`Pedido: ${label(o.orderTitle)}`.trim(), cleanText(o.message, BODY_MAX)],
          [o.itemCount ? `Itens: ${o.itemCount}` : '', total && `Total: ${total}`].filter(Boolean),
        ),
        contextInfo: o.contextInfo,
      };
    }
    case 'groupInviteMessage': {
      const g = m.groupInviteMessage ?? {};
      const code = /^[\w-]{10,40}$/.exec(g.inviteCode ?? '')?.[0];
      return {
        text: withOptions(
          [`Convite para o grupo ${label(g.groupName)}`.trim(), cleanText(g.caption, BODY_MAX)],
          code ? [`https://chat.whatsapp.com/${code}`] : [],
        ),
        contextInfo: g.contextInfo,
      };
    }
    case 'placeholderMessage':
      return PHONE_ONLY;
    default:
      return null;
  }
}
