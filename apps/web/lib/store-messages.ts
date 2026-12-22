import type { MessageKey, Translate } from './i18n';
import type { NumberItem } from './types';

// Messages the store's panel asks for (78-store-messages): what the store page, the events and the
// history of changes say of them.

/** The phones of the test list, one on each line. */
export const linesOf = (text: string): string[] =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

/** The company's numbers; the one that is saved shows even when it is no longer among them. */
export function numberChoices(
  tr: Translate,
  numbers: NumberItem[] | null,
  companyId: string,
  saved: string | null,
): { value: string; label: string }[] {
  const mine = (numbers ?? [])
    .filter((n) => n.company.id === companyId)
    .map((n) => ({ value: n.id, label: n.label }));
  const lost = saved !== null && !mine.some((n) => n.value === saved);
  return [
    { value: '', label: tr('storeMessages.noNumber') },
    ...mine,
    ...(lost
      ? [
          {
            value: saved,
            label: tr(numbers === null ? 'common.loading' : 'storeMessages.numberGone'),
          },
        ]
      : []),
  ];
}

const REASONS: Record<string, MessageKey> = {
  invalid: 'storeMessages.invalid',
  no_whatsapp: 'storeMessages.noWhatsapp',
  not_on_whatsapp: 'storeMessages.notOnWhatsapp',
  lookup_limit: 'storeMessages.lookupLimit',
  lookup_failed: 'storeMessages.lookupFailed',
  test_number_only: 'storeMessages.testNumberOnly',
  expired: 'storeMessages.expired',
  whatsapp_disconnected: 'storeMessages.disconnected',
};

/** Why a request was not accepted; null for the reasons every message of a store may have. */
export const askedFailureText = (tr: Translate, code: string): string | null => {
  const key = Object.hasOwn(REASONS, code) ? REASONS[code] : undefined;
  return key ? tr(key) : null;
};

/** What an audit row says changed. */
export function messageRulesText(tr: Translate, detail: Record<string, unknown>): string {
  const parts: Record<string, MessageKey> = {
    defaultNumberId: 'storeMessages.partNumber',
    testNumbers: 'storeMessages.partTest',
    tellMessages: detail.tellMessages ? 'storeMessages.partTellOn' : 'storeMessages.partTellOff',
  };
  return (Array.isArray(detail.changed) ? detail.changed : [])
    .flatMap((k) => (Object.hasOwn(parts, String(k)) ? [tr(parts[String(k)] as MessageKey)] : []))
    .join('; ');
}
