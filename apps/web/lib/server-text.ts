// Texts the api writes for the panel, said in the reader's language (65-i18n-web criterion 10): by
// a code beside the text when there is one, else by the few texts that are stored as they are.

import { type MessageKey, messageOf, type Translate } from './i18n';
import { toldAmount } from './money';

/** What the database holds, whatever the panel's language: compared and sent as it is. */
export const STORED = { name: 'Nome', phone: 'Telefone', yes: 'Sim', no: 'Não' } as const;

/** The panel's text for a code, or what came with it when the code is unknown. */
const byCode = (
  tr: Translate,
  keys: Record<string, MessageKey>,
  code: string | undefined,
  text: string | undefined,
): string => {
  const key = code && Object.hasOwn(keys, code) ? keys[code] : undefined;
  return key ? tr(key) : (text ?? '');
};

// ------------------------------------------------------------------ tools

const TOOL: Record<string, MessageKey> = {
  read_contact: 'server.readContact',
  save_field: 'server.saveField',
  add_tag: 'server.addTag',
  remove_tag: 'server.removeTag',
  create_deal: 'server.createDeal',
  move_deal: 'server.moveDeal',
  internal_note: 'server.internalNote',
  suggest_tag: 'server.suggestTag',
  date_time: 'server.dateTime',
  calculator: 'server.calculator',
  read_page: 'server.readPage',
  search_knowledge: 'server.searchKnowledge',
  search_products: 'server.searchProducts',
  send_product_photo: 'server.sendProductPhoto',
  search_web: 'server.searchWeb',
};
const ABOUT: Record<string, MessageKey> = {
  read_contact: 'server.readContactAbout',
  save_field: 'server.saveFieldAbout',
  add_tag: 'server.addTagAbout',
  remove_tag: 'server.removeTagAbout',
  create_deal: 'server.createDealAbout',
  move_deal: 'server.moveDealAbout',
  internal_note: 'server.internalNoteAbout',
  suggest_tag: 'server.suggestTagAbout',
  date_time: 'server.dateTimeAbout',
  calculator: 'server.calculatorAbout',
  read_page: 'server.readPageAbout',
  search_knowledge: 'server.searchKnowledgeAbout',
  search_products: 'server.searchProductsAbout',
  search_web: 'server.searchWebAbout',
};
export const toolName = (tr: Translate, t: { id: string; label?: string }) =>
  byCode(tr, TOOL, t.id, t.label ?? t.id);
export const toolAbout = (tr: Translate, t: { id: string; about: string }) =>
  byCode(tr, ABOUT, t.id, t.about);

const REASON: Record<string, MessageKey> = {
  hidden: 'server.hidden',
  no_store: 'server.noStore',
  no_search_provider: 'server.noSearchProvider',
  schema: 'server.mcpSchema',
  name: 'server.mcpName',
  gone: 'server.mcpGone',
};
/** Why a tool, ours or of an MCP server, can't be used. */
export const toolReason = (tr: Translate, t: { reason?: string; reasonCode?: string }) =>
  byCode(tr, REASON, t.reasonCode, t.reason);

/** What a test did not do: the result of a tool that only runs in a real conversation. */
export function simulatedResult(
  tr: Translate,
  t: { name: string; args?: Record<string, string>; result: string },
): string {
  const a = t.args;
  if (!a) return tr('server.nothingRun');
  const pipeline = a.pipeline ? tr('server.inPipeline', { pipeline: a.pipeline }) : '';
  const data = [
    ...(a.owner ? [tr('server.dealOwner', { owner: a.owner })] : []),
    ...(a.close_on ? [tr('server.dealCloseOn', { date: a.close_on })] : []),
    ...Object.entries(a).flatMap(([k, v]) =>
      k.startsWith('field_') ? [`${k.slice('field_'.length)} ${v}`] : [],
    ),
  ].join(', ');
  const filled = data ? tr('server.withDealData', { data }) : '';
  const would = () => {
    switch (t.name) {
      case 'save_field':
        return tr('server.wouldSaveField', { field: a.field, value: a.value });
      case 'add_tag':
        return tr('server.wouldAddTag', { tag: a.tag });
      case 'remove_tag':
        return tr('server.wouldRemoveTag', { tag: a.tag });
      case 'create_deal':
        return `${tr('server.wouldCreateDeal', {
          title: a.title,
          value: a.value ? ` (${toldAmount(tr, a.value)})` : '',
          pipeline,
        })}${filled}`;
      case 'move_deal':
        return a.stage
          ? `${tr('server.wouldMoveDeal', { deal: a.deal, stage: a.stage, pipeline })}${filled}`
          : tr('server.wouldFillDeal', { deal: a.deal, data });
      case 'suggest_tag':
        return tr('server.wouldSuggestTag', { tag: a.tag });
      case 'internal_note':
        return tr('server.wouldWriteNote', { text: a.text });
      default:
        return null;
    }
  };
  if (t.name === 'read_contact') return tr('server.sampleContact');
  if (t.name === 'send_product_photo') return tr('server.wouldSendPhoto', { product: a.product });
  const text = would();
  return text ? tr('server.nothingSaved', { would: text }) : t.result;
}

// ------------------------------------------------------------------ search, providers, import

const SEARCH: Record<string, MessageKey> = {
  no_provider: 'server.noProvider',
  search_monthly_limit: 'server.searchMonthlyLimit',
  search_auth: 'server.searchAuth',
  search_limit: 'server.searchLimit',
  search_json: 'server.searchJson',
  search_timeout: 'server.searchTimeout',
  search_unavailable: 'server.searchUnavailable',
};
export const searchFailure = (tr: Translate, t: { code: string; text: string }) =>
  byCode(tr, SEARCH, t.code, t.text);

const HTTP: Record<string, MessageKey> = {
  blocked_url: 'server.httpBlockedUrl',
  http_address: 'server.httpAddress',
  http_redirect: 'server.httpRedirect',
  http_timeout: 'server.httpTimeout',
  http_too_large: 'server.httpTooLarge',
  http_unreachable: 'server.httpUnreachable',
  http_limit: 'server.httpLimit',
  http_rate: 'server.httpRate',
  http_unknown: 'server.httpUnknown',
  credential_missing: 'server.httpCredentialMissing',
  credential_host: 'server.httpCredentialHost',
  credential_unreadable: 'server.httpCredentialUnreadable',
};
/** Why a flow's HTTP call failed. */
export const httpFailure = (tr: Translate, c: { code?: string; status?: number }) =>
  c.code || c.status === undefined
    ? byCode(tr, HTTP, c.code, tr('server.httpFailed'))
    : tr('server.httpStatus', { status: c.status });

export const providerName = (tr: Translate, p: { id: string; label: string }) =>
  p.id === 'custom' ? tr('server.customProvider') : p.label;

/** The example address, with the part the person fills in named in their language. */
export const addressExample = (tr: Translate, hint: string | undefined) =>
  hint?.replace(/<[^>]*>/, tr('server.accountIdPlaceholder')) ?? 'https://';

export interface SkippedRow {
  line: number;
  reason: string;
  code?: string;
  first?: number;
  field?: string;
}
export function skippedReason(tr: Translate, s: SkippedRow): string {
  switch (s.code) {
    case 'phone':
      return tr('server.importPhone');
    case 'repeated':
      return tr('server.importRepeated', { first: s.first });
    case 'field':
      return tr('server.importField', { field: s.field });
    case 'tag':
      return tr('server.importTag');
    default:
      return s.reason;
  }
}

// ------------------------------------------------------------------ the builder's own replies

const REPLY: Record<string, MessageKey> = {
  no_proposal: 'server.noProposal',
  agents_only: 'server.agentsOnly',
  ready: 'server.proposalReady',
};
export const builderReply = (tr: Translate, r: { reply?: string; replyCode?: string }) =>
  byCode(tr, REPLY, r.replyCode, r.reply);

// ------------------------------------------------------------------ stored texts

/** The panel's text for a Portuguese one the database holds, or the same text when it is not ours. */
const byStored = (tr: Translate, keys: readonly MessageKey[], text: string): string => {
  const key = keys.find((k) => messageOf('pt-BR', k) === text);
  return key ? tr(key) : text;
};

/** A tool in the history of a conversation, stored by its label; an MCP tool keeps its own. */
export const storedToolName = (tr: Translate, label: string) =>
  byStored(tr, [...Object.values(TOOL), 'server.loadSkill'], label);

/** Why an HTTP call failed, in the history of a conversation. */
export function storedHttpFailure(tr: Translate, text: string): string {
  const status = /\d+/.exec(text)?.[0];
  if (status && text === messageOf('pt-BR', 'server.httpStatus').replace('{status}', status)) {
    return tr('server.httpStatus', { status });
  }
  return byStored(tr, [...Object.values(HTTP), 'server.httpFailed'], text);
}

/** A built-in field in a contact's history; a workspace's own field keeps its label. */
export const fieldName = (tr: Translate, field: string) =>
  field === STORED.name ? tr('common.name') : field === STORED.phone ? tr('contacts.phone') : field;

/** A yes or no field is stored as text (criterion 9a). */
export const yesNoText = (tr: Translate, v: string) =>
  v === STORED.yes ? tr('common.yes') : v === STORED.no ? tr('common.no') : v;

const KINDS: MessageKey[] = [
  'server.image',
  'server.video',
  'server.audio',
  'server.document',
  'server.sticker',
  'server.location',
  'server.contact',
  'server.unsupported',
  'server.seeOnPhone',
];

/** The last message in the list: a photo or an audio is stored as `[Imagem]` and what follows. */
export function previewLine(tr: Translate, text: string): string {
  if (!text.startsWith('[')) return text;
  for (const key of KINDS) {
    const stored = messageOf('pt-BR', key);
    if (text.startsWith(stored)) return tr(key) + text.slice(stored.length);
  }
  const [before, after] = messageOf('pt-BR', 'server.audioLength').split('{length}') as [
    string,
    string,
  ];
  const length = text.startsWith(before) ? /^\d+:\d\d/.exec(text.slice(before.length))?.[0] : null;
  return length && text.startsWith(after, before.length + length.length)
    ? tr('server.audioLength', { length }) +
        text.slice(before.length + length.length + after.length)
    : text;
}
