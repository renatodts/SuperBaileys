// Webhooks of a flow (51-http-integrations S3): the shapes of `/bot-agents/:id/webhooks` and the
// Portuguese text of what the api answers. The address is only known right after it is made.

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
export function webhookExample(w: Pick<Webhook, 'phonePath' | 'namePath' | 'vars'>): string {
  const root: Record<string, unknown> = {};
  put(root, w.phonePath, '11987654321');
  if (w.namePath) put(root, w.namePath, 'Maria Souza');
  for (const v of w.vars) if (v.path) put(root, v.path, `valor de ${v.name}`);
  return JSON.stringify(root, null, 2);
}

const REASON: Record<string, string> = {
  expired: 'demorou demais',
  webhook_gone: 'o webhook foi excluído',
  webhook_off: 'o webhook está desligado',
  flow_off: 'o fluxo está desligado',
  flow_invalid: 'o fluxo tem um erro',
  number_off: 'o número está desconectado',
  own_number: 'o telefone é o do próprio número',
  contact_off: 'o contato está marcado para não usar bot',
  new_not_allowed: 'a pessoa nunca escreveu para este número',
  new_limit: 'limite diário de contatos novos',
  not_on_whatsapp: 'o telefone não está no WhatsApp',
  lookup_failed: 'não foi possível confirmar o telefone',
  busy: 'a conversa está em andamento',
  bot_off: 'o bot está desligado nesta conversa',
  human_recent: 'alguém da equipe escreveu há pouco',
  too_many: 'limite diário desta conversa',
  failed: 'houve uma falha',
  too_large: 'conteúdo grande demais',
  invalid_signature: 'assinatura inválida',
  invalid_json: 'o conteúdo não é JSON',
  invalid_phone: 'telefone não encontrado ou inválido',
  rate_limited: 'muitas chamadas por minuto',
};

/** One call in words (criterion 31). */
export function callText(c: Pick<WebhookCall, 'status' | 'reason'>): string {
  const why = c.reason ? `: ${REASON[c.reason] ?? 'motivo desconhecido'}` : '';
  switch (c.status) {
    case 'started':
      return 'Iniciou';
    case 'repeated':
      return 'Repetido';
    case 'refused':
      return `Recusado${why}`;
    case 'pending':
      return 'Em andamento';
    default:
      return `Não iniciou${why}`;
  }
}

const FIELD_TEXT: Record<string, string> = {
  name: 'Informe um nome de até 60 caracteres.',
  numberId: 'Escolha um número da empresa.',
  phonePath: 'Informe o campo do telefone, como cliente.telefone.',
  namePath: 'Confira o campo do nome, como cliente.nome.',
  vars: 'Confira as variáveis: cada uma precisa de um campo e de um nome próprio, com letras minúsculas, números e _.',
  signHeader: 'Informe o nome do cabeçalho da assinatura, como X-Hub-Signature-256.',
  signSecret: 'Informe o segredo da assinatura, com pelo menos 4 caracteres e sem acentos.',
};

export function webhookErrorText(
  code: string | undefined,
  body: Record<string, unknown> = {},
): string {
  switch (code) {
    case 'invalid_webhook':
      return FIELD_TEXT[String(body.field)] ?? 'Confira os campos: algum valor é inválido.';
    case 'invalid_request':
      return 'Confira os campos: algum valor é inválido.';
    case 'name_taken':
      return 'Este fluxo já tem um webhook com esse nome.';
    case 'too_many_webhooks':
      return `Limite de ${WEBHOOKS_PER_FLOW} webhooks por fluxo atingido.`;
    case 'forbidden':
      return 'Você não tem permissão para isso.';
    case 'not_found':
      return 'Webhook não encontrado.';
    default:
      return 'Não foi possível concluir. Tente de novo.';
  }
}

/** The end of the question that deletes a flow: the webhooks that go with it (criterion 37). */
export const deletedWithFlow = (names: string[]): string =>
  names.length === 0
    ? ''
    : names.length === 1
      ? ` O webhook ${names[0]} também será excluído.`
      : ` Os webhooks ${names.join(', ')} também serão excluídos.`;
