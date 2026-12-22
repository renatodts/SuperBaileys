// Webhooks of a flow (51-http-integrations S3): the shapes of `/bot-agents/:id/webhooks` and the
// Portuguese text of what the api answers. The address is only known right after it is made.

import type { Translate } from './i18n';

export const WEBHOOK_NAME_MAX = 60;
export const WEBHOOK_VARS_MAX = 20;
export const WEBHOOKS_PER_FLOW = 10;

export interface WebhookVar {
  path: string;
  name: string;
}

export interface WebhookCall {
  id: string;
  at: string;
  status: string;
  reason: string | null;
}

export interface Webhook {
  id: string;
  name: string;
  active: boolean;
  number: { id: string; label: string };
  phonePath: string;
  namePath: string | null;
  vars: WebhookVar[];
  allowNew: boolean;
  signHeader: string | null;
  calls: WebhookCall[];
}

export interface WebhookDraft {
  name: string;
  numberId: string;
  phonePath: string;
  namePath: string;
  vars: WebhookVar[];
  allowNew: boolean;
  active: boolean;
  signed: boolean;
  signHeader: string;
  signSecret: string;
}

export const newWebhookDraft = (numberId: string): WebhookDraft => ({
  name: '',
  numberId,
  phonePath: 'telefone',
  namePath: '',
  vars: [],
  allowNew: false,
  active: true,
  signed: false,
  signHeader: '',
  signSecret: '',
});

export const draftOfWebhook = (w: Webhook): WebhookDraft => ({
  name: w.name,
  numberId: w.number.id,
  phonePath: w.phonePath,
  namePath: w.namePath ?? '',
  vars: w.vars.map((v) => ({ ...v })),
  allowNew: w.allowNew,
  active: w.active,
  signed: w.signHeader !== null,
  signHeader: w.signHeader ?? '',
  signSecret: '',
});

/** The request body of a save; a signature secret left blank is not sent, so the stored one stays. */
export const webhookBody = (d: WebhookDraft): Record<string, unknown> => ({
  name: d.name.trim(),
  numberId: d.numberId,
  phonePath: d.phonePath.trim(),
  namePath: d.namePath.trim() || null,
  vars: d.vars
    .map((v) => ({ path: v.path.trim(), name: v.name.trim() }))
    .filter((v) => v.path || v.name),
  allowNew: d.allowNew,
  active: d.active,
  signing: d.signed
    ? { header: d.signHeader.trim(), ...(d.signSecret ? { secret: d.signSecret } : {}) }
    : null,
});

export const webhookAddress = (origin: string, id: string, secret: string): string =>
  `${origin}/api/hooks/${id}/${secret}`;

/** Puts a value at a dotted path; a part made of digits is a place in a list. */
function put(root: Record<string, unknown>, path: string, value: string): void {
  const keys = path.split('.');
  let at: Record<string, unknown> = root;
  keys.forEach((key, i) => {
    if (i === keys.length - 1) {
      if (!Object.hasOwn(at, key)) define(at, key, value);
      return;
    }
    const next = Object.hasOwn(at, key) ? at[key] : undefined;
    if (typeof next !== 'object' || next === null) {
      define(at, key, /^\d+$/.test(keys[i + 1] as string) ? [] : {});
    }
    at = at[key] as Record<string, unknown>;
  });
}
const define = (o: object, key: string, value: unknown) =>
  Object.defineProperty(o, key, { value, enumerable: true, configurable: true, writable: true });

/** What the other system should send (criterion 22), made from the chosen paths. */
export function webhookExample(
  tr: Translate,
  w: Pick<Webhook, 'phonePath' | 'namePath' | 'vars'>,
): string {
  const root: Record<string, unknown> = {};
  put(root, w.phonePath, '11987654321');
  if (w.namePath) put(root, w.namePath, tr('webhooks.marySmith'));
  for (const v of w.vars) if (v.path) put(root, v.path, tr('webhooks.valueOfV', { v: v.name }));
  return JSON.stringify(root, null, 2);
}

const reasonTexts = (tr: Translate): Record<string, string> => ({
  expired: tr('webhooks.itTookTooLong'),
  webhook_gone: tr('webhooks.theWebhookWasDeleted'),
  webhook_off: tr('webhooks.theWebhookIsOff'),
  flow_off: tr('webhooks.theFlowIsOff'),
  flow_invalid: tr('webhooks.theFlowHasAnError'),
  number_off: tr('webhooks.theNumberIsDisconnected'),
  own_number: tr('webhooks.thePhoneIsTheNumbersOwn'),
  contact_off: tr('webhooks.theContactIsMarkedNotTo'),
  new_not_allowed: tr('webhooks.thePersonHasNeverWrittenTo'),
  new_limit: tr('webhooks.dailyLimitOfNewContacts'),
  not_on_whatsapp: tr('webhooks.thePhoneIsntOnWhatsapp'),
  lookup_failed: tr('webhooks.thePhoneCouldntBeConfirmed'),
  busy: tr('webhooks.theConversationIsInProgress'),
  bot_off: tr('webhooks.theBotIsOffInThis'),
  human_recent: tr('webhooks.someoneFromTheTeamWroteRecently'),
  too_many: tr('webhooks.dailyLimitOfThisConversation'),
  failed: tr('webhooks.thereWasAFailure'),
  too_large: tr('webhooks.contentTooBig'),
  invalid_signature: tr('webhooks.invalidSignature'),
  invalid_json: tr('webhooks.theContentIsntJson'),
  invalid_phone: tr('webhooks.phoneNotFoundOrInvalid'),
  rate_limited: tr('webhooks.tooManyCallsAMinute'),
});

/** One call in words (criterion 31). */
export function callText(tr: Translate, c: Pick<WebhookCall, 'status' | 'reason'>): string {
  const why = c.reason ? `: ${reasonTexts(tr)[c.reason] ?? tr('webhooks.unknownReason')}` : '';
  switch (c.status) {
    case 'started':
      return tr('webhooks.started');
    case 'repeated':
      return tr('webhooks.repeated');
    case 'refused':
      return tr('webhooks.refusedWhy', { why });
    case 'pending':
      return tr('webhooks.inProgress');
    default:
      return tr('webhooks.didntStartWhy', { why });
  }
}

const fieldTexts = (tr: Translate): Record<string, string> => ({
  name: tr('webhooks.enterANameOfUpTo'),
  numberId: tr('webhooks.chooseOneOfTheCompanysNumbers'),
  phonePath: tr('webhooks.enterThePhoneFieldLikeCustomer'),
  namePath: tr('webhooks.checkTheNameFieldLikeCustomer'),
  vars: tr('webhooks.checkTheVariablesEachOneNeeds'),
  signHeader: tr('webhooks.enterTheNameOfTheSignature'),
  signSecret: tr('webhooks.enterTheSignatureSecretWithAt'),
});

export function webhookErrorText(
  tr: Translate,
  code: string | undefined,
  body: Record<string, unknown> = {},
): string {
  switch (code) {
    case 'invalid_webhook':
      return fieldTexts(tr)[String(body.field)] ?? tr('common.checkTheFieldsAValueIs');
    case 'invalid_request':
      return tr('common.checkTheFieldsAValueIs');
    case 'name_taken':
      return tr('webhooks.thisFlowAlreadyHasAWebhook');
    case 'too_many_webhooks':
      return tr('webhooks.limitOfWebhooksperflowWebhooksPerFlow', {
        webhooksperflow: WEBHOOKS_PER_FLOW,
      });
    case 'forbidden':
      return tr('common.youDontHavePermissionToDo');
    case 'not_found':
      return tr('webhooks.webhookNotFound');
    default:
      return tr('common.couldntFinishTryAgain');
  }
}

/** The end of the question that deletes a flow: the webhooks that go with it (criterion 37). */
export const deletedWithFlow = (tr: Translate, names: string[]): string =>
  names.length === 0
    ? ''
    : names.length === 1
      ? tr('webhooks.theWebhookNamesWillAlsoBe', { names: names[0] })
      : tr('webhooks.theWebhooksNamesWillAlsoBe', { names: names.join(', ') });
