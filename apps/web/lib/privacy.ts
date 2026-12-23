import type { MessageKey, Translate } from './i18n';

// Erasing a person (88-privacy): what the dialog says, and the log of who was erased.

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
