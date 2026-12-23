import { phoneLabel } from './crm';
import { dateText } from './dates';
import type { MessageKey, Translate } from './i18n';
import { dayLabel } from './sales';

// Privacy (93-privacy): what the dialog of an erasure says, the log of who was erased, and the words of the
// requests and of who receives data.

export interface ErasurePreview {
  name: string | null;
  phone: string | null;
  counts: {
    conversations: number;
    messages: number;
    files: number;
    deals: number;
    dealsWon: number;
    salesOpen: number;
    groupMessages: number;
    orders: number;
  };
}

/** What goes, one line for each kind there is (criterion 2). */
export function erasedLines(tr: Translate, c: ErasurePreview['counts']): string[] {
  const line = (key: MessageKey, n: number) => (n > 0 ? [tr(key, { n })] : []);
  return [
    tr('privacy.theContact'),
    ...line('privacy.conversations', c.conversations),
    ...line('privacy.messages', c.messages),
    ...line('privacy.groupMessages', c.groupMessages),
    ...line('privacy.files', c.files),
    ...(c.dealsWon > 0
      ? [tr('privacy.dealsWon', { n: c.deals, won: c.dealsWon })]
      : line('privacy.deals', c.deals)),
  ];
}

/** What else happens: sales that end, and orders that stay without the person. */
export function erasureNotes(tr: Translate, c: ErasurePreview['counts']): string[] {
  return [
    ...(c.salesOpen > 0 ? [tr('privacy.salesOpen', { n: c.salesOpen })] : []),
    ...(c.orders > 0 ? [tr('privacy.ordersStay', { n: c.orders })] : []),
  ];
}

export const isWord = (typed: string, word: string) =>
  typed.trim().toLocaleLowerCase() === word.toLocaleLowerCase();

const DONE: Record<string, MessageKey> = {
  'contact.create': 'privacy.erasedContactCreate',
  'contact.update': 'privacy.erasedContactUpdate',
  'contact.data_export': 'privacy.erasedCopy',
  'contact.import': 'privacy.erasedContactUpdate',
  'contact.delete': 'privacy.erasedContactDelete',
  'contact.merge': 'privacy.erasedContactMerge',
  'contact.tag_add': 'privacy.erasedTagAdd',
  'contact.tag_remove': 'privacy.erasedTagRemove',
  'contact.ai_autofill': 'privacy.erasedAiAutofill',
  'contact.bot': 'privacy.erasedBot',
  'store_order.link': 'privacy.erasedOrderLink',
  'conversation.start': 'privacy.erasedConversationStart',
  'deal.create': 'privacy.erasedDealCreate',
  'deal.move': 'privacy.erasedDealMove',
  'deal.status': 'privacy.erasedDealStatus',
  'deal.update': 'privacy.erasedDealUpdate',
  'deal.items': 'privacy.erasedDealUpdate',
  'deal.terms': 'privacy.erasedDealUpdate',
  'deal.delete': 'privacy.erasedDealDelete',
  'deal.store_loss': 'privacy.erasedDealStore',
  'deal.link_renew': 'privacy.erasedDealStore',
  'deal.link_send': 'privacy.erasedDealStore',
};

/** The sentence of a row that lost its contact (criterion 8); null when it still has one. */
export function erasedSentence(
  tr: Translate,
  item: { action: string; detail: Record<string, unknown> },
  who: string,
): string | null {
  // its own sentence names nobody
  if (item.detail.erased !== true || item.action === 'contact.not_duplicate') return null;
  return tr(DONE[item.action] ?? 'privacy.erasedOther', { who });
}

// ------------------------------------------------- Settings › Service › Privacy

export const KINDS = ['access', 'copy', 'correction', 'erasure', 'objection', 'other'] as const;
export type RequestKind = (typeof KINDS)[number];
export const OUTCOMES = ['done', 'legal_duty', 'identity', 'repeated'] as const;
export type RequestOutcome = (typeof OUTCOMES)[number];
export const LAWS = ['lgpd', 'gdpr'] as const;
export const BASES = ['contract', 'consent', 'legitimate_interest', 'legal_duty'] as const;

export interface PrivacyDetails {
  law: (typeof LAWS)[number];
  controller: string;
  contactEmail: string;
  basis: (typeof BASES)[number] | null;
}

export interface Recipient {
  kind: 'ai' | 'transcription' | 'web_search' | 'web_page' | 'mcp' | 'http' | 'store';
  name: string;
  host: string | null;
}

export interface CompanyPrivacy {
  details: PrivacyDetails;
  open: number;
  recipients: Recipient[];
}

export interface PrivacyRequest {
  id: string;
  kind: RequestKind;
  contact: { id: string; name: string | null; phone: string | null } | null;
  receivedOn: string;
  dueOn: string;
  late: boolean;
  outcome: RequestOutcome | null;
  closedAt: string | null;
  closedByName: string | null;
}

export interface RequestPage {
  items: PrivacyRequest[];
  total: number;
  page: number;
  pageSize: number;
}

export const KIND_KEYS: Record<RequestKind, MessageKey> = {
  access: 'privacy.kindAccess',
  copy: 'privacy.kindCopy',
  correction: 'privacy.kindCorrection',
  erasure: 'privacy.kindErasure',
  objection: 'privacy.kindObjection',
  other: 'privacy.kindOther',
};
export const OUTCOME_KEYS: Record<RequestOutcome, MessageKey> = {
  done: 'privacy.outcomeDone',
  legal_duty: 'privacy.outcomeLegalDuty',
  identity: 'privacy.outcomeIdentity',
  repeated: 'privacy.outcomeRepeated',
};
export const LAW_KEYS: Record<(typeof LAWS)[number], MessageKey> = {
  lgpd: 'privacy.lgpd',
  gdpr: 'privacy.gdpr',
};
export const BASIS_KEYS: Record<(typeof BASES)[number], MessageKey> = {
  contract: 'privacy.basisContract',
  consent: 'privacy.basisConsent',
  legitimate_interest: 'privacy.basisLegitimateInterest',
  legal_duty: 'privacy.basisLegalDuty',
};
export const RECIPIENT_KEYS: Record<Recipient['kind'], MessageKey> = {
  ai: 'privacy.receivesAi',
  transcription: 'privacy.receivesTranscription',
  web_search: 'privacy.receivesWebSearch',
  web_page: 'privacy.receivesWebPage',
  mcp: 'privacy.receivesMcp',
  http: 'privacy.receivesHttp',
  store: 'privacy.receivesStore',
};

const word = (tr: Translate, keys: Record<string, MessageKey>, v: unknown) => {
  const key = keys[String(v)];
  return key ? tr(key) : String(v ?? '');
};

/** Its deadline while it is open, and how it ended after. */
export function requestState(tr: Translate, r: PrivacyRequest): string {
  if (r.outcome)
    return tr('privacy.closedOn', {
      outcome: tr(OUTCOME_KEYS[r.outcome]),
      date: r.closedAt ? dateText(tr, r.closedAt) : dayLabel(tr, r.receivedOn),
    });
  return tr(r.late ? 'privacy.late' : 'privacy.answerBy', { date: dayLabel(tr, r.dueOn) });
}

export function privacyErrorText(tr: Translate, code: string | undefined): string {
  switch (code) {
    case 'date_in_future':
      return tr('privacy.dateInFuture');
    case 'request_closed':
      return tr('privacy.requestClosed');
    case 'invalid_email':
      return tr('privacy.invalidEmail');
    case 'copy_rate_limited':
      return tr('privacy.copyLimit');
    case 'not_found':
      return tr('contacts.contactNotFound');
    default:
      return tr('common.somethingWentWrongTryAgain');
  }
}

/** The rows of the audit log about privacy (criteria 16, 18, 19, 28). */
export function privacySentence(
  tr: Translate,
  item: { action: string; detail: Record<string, unknown> },
  who: string,
  where: string,
): string | null {
  const d = item.detail;
  switch (item.action) {
    case 'privacy.request':
      return tr('privacy.whoRegistered', { who, kind: word(tr, KIND_KEYS, d.kind) });
    case 'privacy.request_close':
      return tr('privacy.whoAnswered', {
        who,
        kind: word(tr, KIND_KEYS, d.kind),
        outcome: word(tr, OUTCOME_KEYS, d.outcome),
      });
    case 'privacy.details':
      return tr('privacy.whoChangedDetails', { who, where });
    case 'contact.data_export':
      return tr('privacy.whoCopied', {
        who,
        name: String(d.name ?? '').trim() || phoneLabel(tr, (d.phone as string | null) ?? null),
      });
    default:
      return null;
  }
}
