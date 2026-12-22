// CRM (08-crm) browser-side types and presentation helpers. Rules stay in the api.

export interface TagView {
  id: string;
  name: string;
  color: string;
}

export interface ContactItem {
  id: string;
  company: { id: string; name: string };
  name: string | null;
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
  /** "Não usar bot" (11-bot criterion 30). */
  botDisabled: boolean;
  /** 34-ai-extra-tools criteria 8, 8a. */
  aiAutofillOff: boolean;
  companyAiAutofill: boolean;
  fields: Record<string, unknown>;
  definitions: FieldDef[];
  canManage: boolean;
  canDelete: boolean;
  /** The phone is the number WhatsApp shows (60-contact-merge criterion 19). */
  phoneOfWhatsApp: boolean;
  /** Version of the WhatsApp photo; null = none (61-crm-tools criterion 13). */
  photo: string | null;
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
export const TAG_COLORS: { value: string; label: string }[] = [
  { value: 'gray', label: 'Cinza' },
  { value: 'red', label: 'Vermelho' },
  { value: 'orange', label: 'Laranja' },
  { value: 'yellow', label: 'Amarelo' },
  { value: 'green', label: 'Verde' },
  { value: 'teal', label: 'Azul-petróleo' },
  { value: 'blue', label: 'Azul' },
  { value: 'purple', label: 'Roxo' },
];

export const FIELD_TYPES: { value: FieldType; label: string }[] = [
  { value: 'text', label: 'Texto' },
  { value: 'number', label: 'Número' },
  { value: 'date', label: 'Data' },
  { value: 'select', label: 'Lista (uma escolha)' },
  { value: 'multiselect', label: 'Lista (várias escolhas)' },
  { value: 'boolean', label: 'Sim ou não' },
  { value: 'email', label: 'E-mail' },
  { value: 'url', label: 'Link' },
  { value: 'money', label: 'Valor em reais' },
];

/** The types whose choices the company writes. */
export const hasOptions = (type: FieldType) => type === 'select' || type === 'multiselect';

/** A stored link the page may open: a web address and nothing else (61-crm-tools criterion 17). */
export const webLink = (value: unknown): string | null =>
  typeof value === 'string' && /^https?:\/\//i.test(value) ? value : null;

/** "+55 11 98765-4321" for Brazilian numbers, "+351912345678" otherwise, "Sem telefone" when none. */
export function phoneLabel(phone: string | null): string {
  if (!phone) return 'Sem telefone';
  const br = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(phone);
  if (br) return `+55 ${br[1]} ${br[2]}-${br[3]}`;
  return `+${phone}`;
}

export const contactName = (name: string | null) => name?.trim() || 'Sem nome';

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

export function statusLabel(c: ContactConversation): string {
  if (c.status === 'waiting') return 'Aguardando';
  if (c.status === 'resolved') return 'Resolvida';
  return c.owner.name ? `Em atendimento por ${c.owner.name}` : 'Em atendimento';
}

/** A field value as the contact page shows it (criteria 24, 27). */
export function fieldValueLabel(def: FieldDef, value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  if (def.type === 'number' && typeof value === 'number') {
    return value.toLocaleString('pt-BR', { maximumFractionDigits: 10 });
  }
  if (def.type === 'money' && typeof value === 'number') {
    return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }
  if (Array.isArray(value)) {
    return value.map((v) => (def.options.includes(v) ? v : `${v} (opção removida)`)).join(', ');
  }
  if (def.type === 'date' && typeof value === 'string') {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : value;
  }
  if (def.type === 'select' && typeof value === 'string' && !def.options.includes(value)) {
    return `${value} (opção removida)`;
  }
  return String(value);
}

/** `contatos-loja-da-ana-2026-12-22.csv` */
export function exportFileName(company: string, now: Date): string {
  const name = keyFromLabel(company).replace(/_/g, '-') || 'empresa';
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((n) => String(n).padStart(2, '0'))
    .join('-');
  return `contatos-${name}-${day}.csv`;
}

/** What the import cannot take back at once (61-crm-tools criterion 11): 10 000 rows, 5 MB. */
export function exportNotes(total: number, size: number | null): string[] {
  const notes: string[] = [];
  if (total > 10_000 || (size ?? 0) > 5 * 1024 * 1024) {
    notes.push(
      'Para importar este arquivo de novo, divida-o em partes de até 10.000 linhas e 5 MB.',
    );
  }
  if (total > 0) notes.push('Contatos sem telefone vão no arquivo, mas não voltam na importação.');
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

export const duplicateReason = (r: DuplicatePair['reason']) =>
  ({ phone: 'Mesmo telefone', group: 'Mesma pessoa em um grupo', name: 'Mesmo nome' })[r];

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const mergeSideText = (s: MergeSide) =>
  `${count(s.conversations, 'conversa', 'conversas')}, ${count(s.deals, 'negócio', 'negócios')}`;

export const lostText = (l: { field: string; value: unknown }) =>
  `${l.field}: ${l.field === 'Telefone' ? phoneLabel(String(l.value)) : [l.value ?? ''].flat().join(', ')}`;

/** Two conversations of one number become one; who stops answering is named (criterion 1). */
export function joinedText(j: MergePreview['joined'][number]): string {
  const base = `As duas conversas do número ${j.number} viram uma`;
  if (!j.loses) return `${base}${j.owner ? `, com ${j.owner}` : ''}.`;
  return j.owner
    ? `${base}, com ${j.owner}. ${j.loses} deixa de atender.`
    : `${base}. ${j.loses} deixa de atender.`;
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
  companyId: string;
}

export const contactCount = (n: number) => count(n, 'contato', 'contatos');

export const pairReason = (r: TagPair['reason']) =>
  ({ spelling: 'Escrita parecida', words: 'Palavras em comum' })[r];

/** What starts using the tag that stays, one line for each kind. */
export function pairUseText(t: Pick<PairTag, 'name' | 'flows' | 'agents'>): string[] {
  const line = (names: string[], one: string, many: string) =>
    names.length === 0
      ? []
      : [
          `${names.length === 1 ? one : many} ${names.join(', ')} ${
            names.length === 1 ? 'passa' : 'passam'
          } a usar a etiqueta que fica.`,
        ];
  return [...line(t.flows, 'O bot', 'Os bots'), ...line(t.agents, 'O agente', 'Os agentes')];
}

/** Whether two names are one tag for the api: case, accents and spaces aside. */
export function sameTagName(a: string, b: string): boolean {
  return foldTag(a) === foldTag(b);
}
const foldTag = (s: string) =>
  s.normalize('NFD').replace(/\p{M}/gu, '').trim().replace(/\s+/g, ' ').toLowerCase();

/** `crmErrorText` for the suggestions tab, where what was not found is a suggestion. */
export function suggestionErrorText(
  code: string | undefined,
  body?: Record<string, unknown>,
): string {
  if (code === 'not_found') return 'Esta sugestão já foi resolvida.';
  if (code === 'tags_changed') return 'As etiquetas mudaram enquanto isso. Tente de novo.';
  return crmErrorText(code, body);
}

/** One sentence per activity row (criterion 30). */
export function activityText(a: ActivityItem): string {
  const d = a.detail;
  switch (a.action) {
    case 'contact.update': {
      const changes = Array.isArray(d.changes)
        ? (d.changes as { field: string; from: unknown; to: unknown }[])
        : [];
      if (changes.length === 0) return `${a.actorName} alterou o contato`;
      return changes
        .map((c) =>
          // 60-contact-merge criterion 17: a phone reads as one
          c.field === 'Telefone'
            ? {
                ...c,
                from: c.from && phoneLabel(String(c.from)),
                to: c.to && phoneLabel(String(c.to)),
              }
            : c,
        )
        .map((ch) =>
          ch.to === null || ch.to === undefined || ch.to === ''
            ? `${a.actorName} apagou ${ch.field} (era ${q(ch.from)})`
            : ch.from === null || ch.from === undefined || ch.from === ''
              ? `${a.actorName} preencheu ${ch.field} com ${q(ch.to)}`
              : `${a.actorName} mudou ${ch.field} de ${q(ch.from)} para ${q(ch.to)}`,
        )
        .join('; ');
    }
    case 'contact.tag_add':
      return `${a.actorName} adicionou a etiqueta ${String(d.tag ?? '')}`;
    case 'contact.tag_remove':
      return `${a.actorName} removeu a etiqueta ${String(d.tag ?? '')}`;
    case 'contact.import':
      return d.created
        ? `${a.actorName} importou o contato por CSV`
        : `${a.actorName} atualizou o contato por CSV`;
    case 'contact.create':
      return `${a.actorName} criou o contato`;
    // 60-contact-merge criterion 10
    case 'contact.merge': {
      const other = d.other as { name?: string | null; phone?: string | null } | undefined;
      const lost = Array.isArray(d.lost) ? (d.lost as MergePreview['lost']) : [];
      const who = other?.name?.trim() || phoneLabel(other?.phone ?? null);
      const left = lost.length > 0 ? `. Não ficou: ${lost.map(lostText).join('; ')}` : '';
      return `${a.actorName} mesclou o contato ${who} neste${left}`;
    }
    case 'contact.not_duplicate': {
      const other = d.other as { name?: string | null; phone?: string | null } | undefined;
      return `${a.actorName} disse que ${other?.name?.trim() || phoneLabel(other?.phone ?? null)} é outra pessoa`;
    }
    case 'contact.bot':
      return d.to
        ? `${a.actorName} marcou "Não usar bot"`
        : `${a.actorName} desmarcou "Não usar bot"`;
    default:
      return `${a.actorName}: ${a.action}`;
  }
}

/** Error codes of the CRM routes as the panel shows them. */
export function crmErrorText(code: string | undefined, body?: Record<string, unknown>): string {
  switch (code) {
    case 'tag_exists':
      return 'Já existe uma etiqueta com esse nome nesta empresa.';
    case 'field_exists':
      return 'Já existe um campo com essa chave nesta empresa.';
    // 41-base-components criterion 4 (AD-057)
    case 'order_changed':
      return 'A lista mudou enquanto você movia o item. Confira a ordem e tente de novo.';
    case 'limit_reached':
      return body?.limit === 'fields'
        ? 'Limite de 50 campos por empresa atingido.'
        : 'Limite de 100 etiquetas por empresa atingido.';
    case 'invalid_field':
      return `Valor inválido em ${String(body?.label ?? body?.key ?? 'um campo')}.`;
    case 'invalid_phone':
      return 'Telefone inválido.';
    case 'contact_exists':
      return 'Já existe um contato com esse telefone nesta empresa.';
    // 60-contact-merge
    case 'phone_of_whatsapp':
      return 'O número deste contato vem do WhatsApp e não pode ser trocado por outro.';
    case 'different_people':
      return 'Estes contatos usam contas diferentes do WhatsApp e não podem ser mesclados.';
    case 'contact_changed':
      return 'O contato mudou enquanto isso. Confira e tente de novo.';
    // 61-crm-tools criteria 4-7
    case 'number_off':
      return 'Este número não está conectado. Conecte-o em Números ou escolha outro.';
    case 'not_on_whatsapp':
      return 'Este telefone não tem WhatsApp. Confira o número.';
    case 'lookup_failed':
      return 'O WhatsApp não respondeu agora. Tente de novo em instantes.';
    case 'lookup_limit':
      return 'Por hoje, este número já consultou 50 telefones novos. Quem já conversou com a empresa continua disponível; para os outros, tente amanhã ou use outro número.';
    case 'contact_has_history':
      return 'Este contato já conversou pelo WhatsApp e não pode ser excluído.';
    case 'contact_has_deals':
      return 'Este contato tem negócios e não pode ser excluído.';
    case 'too_large':
      return 'O arquivo passa de 5 MB.';
    case 'too_many_rows':
      return body?.max
        ? `São mais de ${Number(body.max).toLocaleString('pt-BR')} contatos. Filtre por etiqueta ou busca e exporte em partes.`
        : 'O arquivo tem mais de 10.000 linhas.';
    case 'invalid_csv':
      return body?.reason === 'no_phone_column'
        ? 'A planilha precisa de uma coluna telefone.'
        : 'A planilha está vazia ou só tem o cabeçalho.';
    case 'forbidden':
      return 'Você não tem permissão para isso.';
    case 'not_found':
      return 'Contato não encontrado.';
    case 'invalid_request':
      return 'Confira os dados e tente de novo.';
    default:
      return 'Não foi possível concluir. Tente de novo.';
  }
}

/** `POST /contacts/import` answer, for the dry and the real run alike (criterion 32). */
export interface ImportReport {
  rows: number;
  created: number;
  updated: number;
  skipped: { line: number; reason: string }[];
  skippedCount: number;
  unknownColumns: string[];
  newTags: string[];
  company: { id: string; name: string };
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
