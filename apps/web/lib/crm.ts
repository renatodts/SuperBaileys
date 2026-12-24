// CRM (08-crm) browser-side types and presentation helpers. Rules stay in the api.

import { numberText, storedDayText } from './dates';
import type { Translate } from './i18n';
import { amountText } from './money';
import { fieldName, type SkippedRow, STORED, yesNoText } from './server-text';

export interface TagView {
  id: string;
  name: string;
  color: string;
}

export interface ContactItem {
  id: string;
  workspace: { id: string; name: string };
  name: string | null;
  /** The name a text to the customer may say (68-contact-names). */
  customerName?: string | null;
  phone: string | null;
  onWhatsApp: boolean;
  tags: TagView[];
}

export interface ContactPage {
  items: ContactItem[];
  total: number;
  page: number;
  pageSize: number;
}

export type FieldType =
  'text' | 'number' | 'date' | 'select' | 'boolean' | 'multiselect' | 'email' | 'url' | 'money';

export interface FieldDef {
  id: string;
  key: string;
  label: string;
  type: FieldType;
  options: string[];
  position: number;
  contacts?: number;
  /** How many contacts or deals hold a value. */
  uses?: number;
  /** A deal's field: also in the form of a new deal (84-new-deal-form criterion 14). */
  showOnCreate?: boolean;
}

export interface TagDef extends TagView {
  contacts: number;
}

export interface ContactConversation {
  id: string;
  number: { id: string; label: string };
  status: 'waiting' | 'open' | 'resolved';
  owner: { type: 'none' | 'user' | 'bot'; id: string | null; name: string | null };
  lastMessageAt: string;
  preview: string | null;
}

export interface ContactDetail extends ContactItem {
  /** "Don't use bot" (11-bot criterion 30). */
  botDisabled: boolean;
  /** 34-ai-extra-tools criteria 8, 8a. */
  aiAutofillOff: boolean;
  aiOff: boolean;
  workspaceAiAutofill: boolean;
  fields: Record<string, unknown>;
  definitions: FieldDef[];
  canManage: boolean;
  canDelete: boolean;
  /** "Erase data" takes the place of "Delete contact" (93-privacy criterion 1). */
  canErase: boolean;
  /** The phone is the number WhatsApp shows (60-contact-merge criterion 19). */
  phoneOfWhatsApp: boolean;
  /** Version of the WhatsApp photo; null = none (61-crm-tools criterion 13). */
  photo: string | null;
  /** Made by an order of the store (71-store-orders); null: by anything else. */
  source: 'store' | null;
  conversations: ContactConversation[];
}

export interface ActivityItem {
  id: string;
  action: string;
  actorName: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

/** The 8 tag colours offered (criterion 15); the api accepts only these. Grey is the import's. */
export const tagColors = (tr: Translate): { value: string; label: string }[] => [
  { value: 'gray', label: tr('contacts.gray') },
  { value: 'red', label: tr('contacts.red') },
  { value: 'orange', label: tr('contacts.orange') },
  { value: 'yellow', label: tr('contacts.yellow') },
  { value: 'green', label: tr('contacts.green') },
  { value: 'teal', label: tr('contacts.teal') },
  { value: 'blue', label: tr('contacts.blue') },
  { value: 'purple', label: tr('contacts.purple') },
];

export const fieldTypes = (tr: Translate): { value: FieldType; label: string }[] => [
  { value: 'text', label: tr('common.text') },
  { value: 'number', label: tr('contacts.number') },
  { value: 'date', label: tr('contacts.date') },
  { value: 'select', label: tr('contacts.singleChoiceList') },
  { value: 'multiselect', label: tr('contacts.multipleChoiceList') },
  { value: 'boolean', label: tr('contacts.yesOrNo') },
  { value: 'email', label: tr('common.email') },
  { value: 'url', label: tr('contacts.link') },
  { value: 'money', label: tr('contacts.amountOfMoney') },
];

/** The types whose choices the workspace writes. */
export const hasOptions = (type: FieldType) => type === 'select' || type === 'multiselect';

/** A stored link the page may open: a web address and nothing else (61-crm-tools criterion 17). */
export const webLink = (value: unknown): string | null =>
  typeof value === 'string' && /^https?:\/\//i.test(value) ? value : null;

/** "+55 11 98765-4321" for Brazilian numbers, "+351912345678" otherwise, "No phone" when none. */
export function phoneLabel(tr: Translate, phone: string | null): string {
  if (!phone) return tr('contacts.noPhone');
  const br = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(phone);
  if (br) return `+55 ${br[1]} ${br[2]}-${br[3]}`;
  return `+${phone}`;
}

export const contactName = (tr: Translate, name: string | null) =>
  name?.trim() || tr('contacts.noName');

/** A contact's name, or its phone when it has none. */
export const personLabel = (tr: Translate, c: { name: string | null; phone: string | null }) =>
  c.name?.trim() ? contactName(tr, c.name) : phoneLabel(tr, c.phone);

/** Key derived from a label (criterion 22): lower-case ASCII, accents removed, spaces to `_`. */
export function keyFromLabel(label: string): string {
  const k = label
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^[0-9_]+/, '')
    .slice(0, 40);
  return k.replace(/_+$/, '');
}

export function statusLabel(tr: Translate, c: ContactConversation): string {
  if (c.status === 'waiting') return tr('common.waiting');
  if (c.status === 'resolved') return tr('contacts.resolved');
  return c.owner.name
    ? tr('contacts.inServiceWithOwner', { owner: c.owner.name })
    : tr('contacts.inService');
}

/** A field value as the contact page shows it (criteria 24, 27). */
export function fieldValueLabel(tr: Translate, def: FieldDef, value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  if (def.type === 'number' && typeof value === 'number') {
    return numberText(tr, value, { maximumFractionDigits: 10 });
  }
  if (def.type === 'money' && typeof value === 'number') {
    return amountText(tr, value);
  }
  if (Array.isArray(value)) {
    return value
      .map((v) => (def.options.includes(v) ? v : tr('contacts.vOptionRemoved', { v })))
      .join(', ');
  }
  if (def.type === 'date' && typeof value === 'string') {
    return storedDayText(tr, value);
  }
  if (def.type === 'select' && typeof value === 'string' && !def.options.includes(value)) {
    return tr('contacts.valueOptionRemoved', { value });
  }
  if (def.type === 'boolean') return yesNoText(tr, String(value));
  return String(value);
}

/** `contacts-ana-s-store-2026-12-22.csv` */
export function exportFileName(tr: Translate, workspace: string, now: Date): string {
  const name = keyFromLabel(workspace).replace(/_/g, '-') || tr('contacts.exportFileWorkspace');
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((n) => String(n).padStart(2, '0'))
    .join('-');
  return tr('contacts.exportFileName', { workspace: name, day });
}

/** What the import cannot take back at once (61-crm-tools criterion 11): 10 000 rows, 5 MB. */
export function exportNotes(tr: Translate, total: number, size: number | null): string[] {
  const notes: string[] = [];
  if (total > 10_000 || (size ?? 0) > 5 * 1024 * 1024) {
    notes.push(tr('contacts.toImportThisFileAgainSplit'));
  }
  if (total > 0) notes.push(tr('contacts.contactsWithoutAPhoneAreIn'));
  return notes;
}

const q = (v: unknown) => `'${v === null || v === undefined || v === '' ? '' : String(v)}'`;

// Merging two contacts (60-contact-merge): what the api answers, in words.

export interface MergeSide {
  id: string;
  name: string | null;
  phone: string | null;
  onWhatsApp: boolean;
  tags: string[];
  conversations: number;
  deals: number;
}

export interface MergePreview {
  keep: MergeSide;
  other: MergeSide;
  result: { name: string | null; phone: string | null; tags: string[] };
  lost: { field: string; value: unknown }[];
  joined: { number: string; owner: string | null; loses: string | null }[];
  refusal: 'different_people' | null;
  version: string;
}

export interface DuplicatePair {
  a: { id: string; name: string | null; phone: string | null; onWhatsApp: boolean };
  b: DuplicatePair['a'];
  reason: 'phone' | 'group' | 'name';
}

export const duplicateReason = (tr: Translate, r: DuplicatePair['reason']) =>
  ({
    phone: tr('contacts.samePhone'),
    group: tr('contacts.samePersonInAGroup'),
    name: tr('contacts.sameName'),
  })[r];

export const mergeSideText = (tr: Translate, s: MergeSide) =>
  tr('contacts.conversationsAndDeals', { conversations: s.conversations, deals: s.deals });

export const lostText = (tr: Translate, l: { field: string; value: unknown }) =>
  `${fieldName(tr, l.field)}: ${l.field === STORED.phone ? phoneLabel(tr, String(l.value)) : [l.value ?? ''].flat().join(', ')}`;

/** Two conversations of one number become one; who stops answering is named (criterion 1). */
export function joinedText(tr: Translate, j: MergePreview['joined'][number]): string {
  const base = tr('contacts.theTwoConversationsOfTheNumber', { number: j.number });
  if (!j.loses) return `${base}${j.owner ? tr('contacts.withOwner', { owner: j.owner }) : ''}.`;
  return j.owner
    ? tr('contacts.baseWithOwnerLosesStopsHandling', { base, owner: j.owner, loses: j.loses })
    : tr('contacts.baseLosesStopsHandlingIt', { base, loses: j.loses });
}

// Tags the AI suggests and similar tags to join (64-tag-suggestions).

export interface SuggestedTag {
  id: string;
  name: string;
  contacts: number;
}

export interface PairTag extends TagDef {
  /** Names of the flows and AI agents that use it. */
  flows: string[];
  agents: string[];
}

export interface TagPair {
  id: string;
  reason: 'spelling' | 'words';
  tags: [PairTag, PairTag];
  /** Contacts that have both. */
  both: number;
}

export interface TagSuggestions {
  names: SuggestedTag[];
  full: boolean;
  pairs: TagPair[];
}

/** The contacts list showing who a suggested name is about. */
export interface SuggestionFilter {
  id: string;
  name: string;
  workspaceId: string;
}

export const contactCount = (tr: Translate, n: number) =>
  tr('contacts.contactCount', { count: numberText(tr, n), n });

/** At most this many pairs come from the api: there may be more. */
const PAIRS_MAX = 100;

/** What waits for a decision, in one line; null when nothing does (114-tags-one-tab). */
export function reviewText(
  tr: Translate,
  s: { names: readonly unknown[]; pairs: readonly unknown[] },
): string | null {
  const [n, p] = [s.names.length, s.pairs.length];
  const names = numberText(tr, n);
  const pairs = `${numberText(tr, p)}${p >= PAIRS_MAX ? '+' : ''}`;
  if (n && p) return tr('contacts.suggestedTagsAndPairs', { names, n, pairs, p });
  if (n) return tr('contacts.suggestedTagCount', { names, n });
  return p ? tr('contacts.similarPairCount', { pairs, p }) : null;
}

export const pairReason = (tr: Translate, r: TagPair['reason']) =>
  ({ spelling: tr('contacts.similarSpelling'), words: tr('contacts.wordsInCommon') })[r];

/** What starts using the tag that stays, one line for each kind. */
export function pairUseText(
  tr: Translate,
  t: Pick<PairTag, 'name' | 'flows' | 'agents'>,
): string[] {
  const { flows, agents } = t;
  const names = (list: string[]) => list.join(', ');
  return [
    flows.length > 0 &&
      tr('contacts.flowsPluralOneTheBotFlows2', { flows: flows.length, flows2: names(flows) }),
    agents.length > 0 &&
      tr('contacts.agentsPluralOneTheAgentAgents2', {
        agents: agents.length,
        agents2: names(agents),
      }),
  ].filter((line) => line !== false);
}

/** Whether two names are one tag for the api: case, accents and spaces aside. */
export function sameTagName(a: string, b: string): boolean {
  return foldTag(a) === foldTag(b);
}
const foldTag = (s: string) =>
  s.normalize('NFD').replace(/\p{M}/gu, '').trim().replace(/\s+/g, ' ').toLowerCase();

/** `crmErrorText` for the review of suggestions, where what was not found is a suggestion. */
export function suggestionErrorText(
  tr: Translate,
  code: string | undefined,
  body?: Record<string, unknown>,
): string {
  if (code === 'not_found') return tr('contacts.thisSuggestionHasAlreadyBeenResolved');
  if (code === 'tags_changed') return tr('contacts.theTagsChangedInTheMeantime');
  return crmErrorText(tr, code, body);
}

/** One sentence per activity row (criterion 30). */
export function activityText(tr: Translate, a: ActivityItem): string {
  const d = a.detail;
  switch (a.action) {
    case 'contact.update': {
      const changes = Array.isArray(d.changes)
        ? (d.changes as { field: string; from: unknown; to: unknown }[])
        : [];
      if (changes.length === 0)
        return tr('contacts.actornameChangedTheContact', { actorName: a.actorName });
      return changes
        .map((c) =>
          // 60-contact-merge criterion 17: a phone reads as one
          c.field === STORED.phone
            ? {
                ...c,
                from: c.from && phoneLabel(tr, String(c.from)),
                to: c.to && phoneLabel(tr, String(c.to)),
              }
            : c,
        )
        .map((ch) =>
          ch.to === null || ch.to === undefined || ch.to === ''
            ? tr('contacts.actornameClearedFieldWasQ', {
                actorName: a.actorName,
                field: fieldName(tr, ch.field),
                q: q(ch.from),
              })
            : ch.from === null || ch.from === undefined || ch.from === ''
              ? tr('contacts.actornameFilledInFieldWithQ', {
                  actorName: a.actorName,
                  field: fieldName(tr, ch.field),
                  q: q(ch.to),
                })
              : tr('contacts.actornameChangedFieldFromQTo', {
                  actorName: a.actorName,
                  field: fieldName(tr, ch.field),
                  q: q(ch.from),
                  q2: q(ch.to),
                }),
        )
        .join('; ');
    }
    case 'contact.tag_add':
      return tr('contacts.actornameAddedTheTagTag', {
        actorName: a.actorName,
        tag: String(d.tag ?? ''),
      });
    case 'contact.tag_remove':
      return tr('contacts.actornameRemovedTheTagTag', {
        actorName: a.actorName,
        tag: String(d.tag ?? ''),
      });
    case 'contact.import':
      return d.created
        ? tr('contacts.actornameImportedTheContactByCsv', { actorName: a.actorName })
        : tr('contacts.actornameUpdatedTheContactByCsv', { actorName: a.actorName });
    case 'contact.create':
      return tr('contacts.actornameCreatedTheContact', { actorName: a.actorName });
    // 71-store-orders criterion 13
    case 'store_order.link':
      return tr('orders.linkedHere', { who: a.actorName, number: String(d.number ?? '') });
    // 60-contact-merge criterion 10
    case 'contact.merge': {
      const other = d.other as { name?: string | null; phone?: string | null } | undefined;
      const lost = Array.isArray(d.lost) ? (d.lost as MergePreview['lost']) : [];
      const who = other?.name?.trim() || phoneLabel(tr, other?.phone ?? null);
      const left =
        lost.length > 0
          ? tr('contacts.notKeptLost', { lost: lost.map((l) => lostText(tr, l)).join('; ') })
          : '';
      return tr('contacts.actornameMergedTheContactWhoInto', { actorName: a.actorName, who, left });
    }
    case 'contact.not_duplicate': {
      const other = d.other as
        | { name?: string | null; phone?: string | null; erased?: boolean }
        | undefined;
      return tr('contacts.actornameSaidThatOtherIsAnother', {
        actorName: a.actorName,
        other:
          other?.erased === true
            ? tr('privacy.erasedAnother')
            : other?.name?.trim() || phoneLabel(tr, other?.phone ?? null),
      });
    }
    case 'contact.bot':
      return d.to
        ? tr('contacts.actornameTurnedOnDontUseBot', { actorName: a.actorName })
        : tr('contacts.actornameTurnedOffDontUseBot', { actorName: a.actorName });
    default:
      return `${a.actorName}: ${a.action}`;
  }
}

/** Error codes of the CRM routes as the panel shows them. */
export function crmErrorText(
  tr: Translate,
  code: string | undefined,
  body?: Record<string, unknown>,
): string {
  switch (code) {
    case 'tag_exists':
      return tr('contacts.aTagWithThisNameAlready');
    case 'field_exists':
      return tr('contacts.aFieldWithThisKeyAlready');
    // 41-base-components criterion 4 (AD-057)
    case 'order_changed':
      return tr('contacts.theListChangedWhileYouWere');
    case 'limit_reached':
      return body?.limit === 'fields'
        ? tr('contacts.limitOf50FieldsPerWorkspace')
        : tr('contacts.limitOf100TagsPerWorkspace');
    case 'invalid_field':
      return tr('contacts.invalidValueInBody', {
        body: String(body?.label ?? body?.key ?? tr('contacts.aField')),
      });
    case 'invalid_phone':
      return tr('contacts.invalidPhone');
    case 'contact_exists':
      return tr('contacts.aContactWithThisPhoneAlready');
    // 60-contact-merge
    case 'phone_of_whatsapp':
      return tr('contacts.thisContactsNumberComesFromWhatsapp');
    case 'different_people':
      return tr('contacts.theseContactsUseDifferentWhatsappAccounts');
    case 'contact_changed':
      return tr('contacts.theContactChangedInTheMeantime');
    // 61-crm-tools criteria 4-7
    case 'number_off':
      return tr('contacts.thisNumberIsntConnectedConnectIt');
    case 'not_on_whatsapp':
      return tr('contacts.thisPhoneIsntOnWhatsappCheck');
    case 'lookup_failed':
      return tr('contacts.whatsappDidntAnswerRightNowTry');
    case 'lookup_limit':
      return tr('contacts.thisNumberHasAlreadyLookedUp');
    case 'contact_has_history':
      return tr('contacts.thisContactHasTalkedOnWhatsapp');
    case 'contact_has_deals':
      return tr('contacts.thisContactHasDealsAndCant');
    case 'too_large':
      return tr('contacts.theFileIsOver5Mb');
    case 'too_many_rows':
      return body?.max
        ? tr('contacts.thereAreMoreThanNumberContacts', {
            number: numberText(tr, Number(body.max)),
          })
        : tr('contacts.theFileHasMoreThan10');
    case 'invalid_csv':
      return body?.reason === 'no_phone_column'
        ? tr('contacts.theSpreadsheetNeedsAPhoneColumn')
        : tr('contacts.theSpreadsheetIsEmptyOrOnly');
    case 'forbidden':
      return tr('common.youDontHavePermissionToDo');
    case 'not_found':
      return tr('contacts.contactNotFound');
    case 'invalid_request':
      return tr('contacts.checkTheDataAndTryAgain');
    default:
      return tr('common.couldntFinishTryAgain');
  }
}

/** `POST /contacts/import` answer, for the dry and the real run alike (criterion 32). */
export interface ImportReport {
  rows: number;
  created: number;
  updated: number;
  skipped: SkippedRow[];
  skippedCount: number;
  unknownColumns: string[];
  newTags: string[];
  workspace: { id: string; name: string };
}

/**
 * The fields a save sends: only those the user changed since editing started, never a value
 * a colleague saved meanwhile (criterion 48, review finding 2). '' clears a field.
 */
export function changedFields(
  keys: string[],
  base: Record<string, string>,
  draft: Record<string, string>,
): Record<string, string | null> {
  const fields: Record<string, string | null> = {};
  for (const k of keys) {
    const now = draft[k] ?? '';
    if (now !== (base[k] ?? '')) fields[k] = now === '' ? null : now;
  }
  return fields;
}
