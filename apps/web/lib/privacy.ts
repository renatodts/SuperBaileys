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
  'contact.ai_off': 'privacy.erasedAiOff',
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
  'deal.store_owner': 'privacy.erasedDealStore',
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

// ------------------------------------------------- Settings › Privacy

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
  kind: 'ai' | 'transcription' | 'knowledge' | 'web_search' | 'web_page' | 'mcp' | 'http' | 'store';
  name: string;
  host: string | null;
}

export const MONTHS = [3, 6, 12, 24, 36, 60] as const;
export interface Retention {
  /** Null: forever. */
  months: (typeof MONTHS)[number] | null;
  from: string | null;
}
export interface RetentionPreview {
  messages: number;
  files: number;
  contacts: number;
}

export interface WorkspacePrivacy {
  details: PrivacyDetails;
  open: number;
  recipients: Recipient[];
  retention: Retention;
  /** Its name in the panel. */
  workspace: string;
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
  knowledge: 'privacy.receivesKnowledge',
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

export const keptText = (tr: Translate, months: number | null) =>
  months ? tr('privacy.nMonths', { n: months }) : tr('privacy.forever');

/** The time chosen, and its first day while that is ahead. */
export function retentionText(tr: Translate, r: Retention, now = new Date()): string {
  const time = keptText(tr, r.months);
  return r.from && new Date(r.from) > now
    ? tr('privacy.startsOn', { time, date: dateText(tr, r.from) })
    : time;
}

/** What a shorter time would delete today; empty when nothing. */
export const retentionLines = (tr: Translate, p: RetentionPreview) => [
  ...(p.messages ? [tr('privacy.retentionMessages', { n: p.messages })] : []),
  ...(p.files ? [tr('privacy.retentionFiles', { n: p.files })] : []),
  ...(p.contacts ? [tr('privacy.retentionContacts', { n: p.contacts })] : []),
];

/** Whether choosing `next` deletes more than today's choice: then it is confirmed first (criterion 24). */
export const keepsLess = (now: number | null, next: number | null) =>
  next !== null && (now === null || next < now);

export const recipientText = (tr: Translate, r: Recipient) => ({
  name: r.name || r.host || tr('privacy.addressVaries'),
  about: [tr(RECIPIENT_KEYS[r.kind]), r.name && r.host].filter(Boolean).join(' · '),
});

/** A name typed by somebody, as plain text in Markdown. */
const plain = (v: string) =>
  v
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\`*_[\]<>#|~&]/g, '\\$&');

/** The record of processing (criterion 29), in Markdown, with what the workspace still has to write. */
export function processingRecord(tr: Translate, p: WorkspacePrivacy, now = new Date()): string {
  const { details: d } = p;
  const part = (title: MessageKey, lines: string[]) =>
    [`## ${tr(title)}`, '', ...lines.map((l) => `- ${l}`), ''].join('\n');
  const missing = tr('privacy.recordMissing');
  return [
    `# ${tr('privacy.recordTitle')}`,
    '',
    tr('privacy.recordOf', { workspace: plain(p.workspace), date: dateText(tr, now) }),
    '',
    part('privacy.recordWho', [
      tr('privacy.recordController', { name: plain(d.controller ?? '') || missing }),
      tr('privacy.recordContact', { email: plain(d.contactEmail ?? '') || missing }),
      tr('privacy.recordLaw', { law: d.law.toUpperCase() }),
      tr('privacy.recordBasis', { basis: d.basis ? tr(BASIS_KEYS[d.basis]) : missing }),
    ]),
    part('privacy.recordWhy', [tr('privacy.recordWhyText')]),
    part('privacy.recordPeople', [
      tr('privacy.recordPeopleContacts'),
      tr('privacy.recordPeopleMessages'),
      tr('privacy.recordPeopleSales'),
      tr('privacy.recordPeopleTeam'),
    ]),
    part('privacy.recordKeep', [
      tr('privacy.recordKeepText', { time: retentionText(tr, p.retention, now) }),
      tr('privacy.recordKeepNote'),
    ]),
    part('privacy.recordRecipients', [
      `${tr('privacy.whatsapp')}: ${tr('privacy.receivesWhatsapp')}`,
      ...p.recipients.map((r) => {
        const { name, about } = recipientText(tr, r);
        return `${plain(name)}: ${plain(about)}`;
      }),
    ]),
    part('privacy.recordSafety', [
      tr('privacy.recordSafetyAccess'),
      tr('privacy.recordSafetyKeys'),
      tr('privacy.recordSafetyLogs'),
    ]),
    part('privacy.recordTodo', [
      tr('privacy.recordTodoCountries'),
      tr('privacy.recordTodoOfficer'),
      tr('privacy.recordTodoHosting'),
      tr('privacy.recordTodoOther'),
    ]),
  ].join('\n');
}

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
    case 'privacy.retention':
      return tr('privacy.whoRetention', { who, time: keptText(tr, d.to as number | null), where });
    case 'contact.ai_off':
      return tr(d.to ? 'privacy.whoAiOff' : 'privacy.whoAiOn', { who });
    case 'contact.erase':
      // nobody of the team did it
      return d.retention ? tr('privacy.retentionErased') : null;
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
