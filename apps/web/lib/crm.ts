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

export type FieldType = 'text' | 'number' | 'date' | 'select';

export interface FieldDef {
  id: string;
  key: string;
  label: string;
  type: FieldType;
  options: string[];
  position: number;
  contacts?: number;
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
  { value: 'select', label: 'Lista' },
];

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
  if (def.type === 'date' && typeof value === 'string') {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : value;
  }
  if (def.type === 'select' && typeof value === 'string' && !def.options.includes(value)) {
    return `${value} (opção removida)`;
  }
  return String(value);
}

const q = (v: unknown) => `'${v === null || v === undefined || v === '' ? '' : String(v)}'`;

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
    case 'contact_has_history':
      return 'Este contato já conversou pelo WhatsApp e não pode ser excluído.';
    case 'contact_has_deals':
      return 'Este contato tem negócios e não pode ser excluído.';
    case 'too_large':
      return 'O arquivo passa de 5 MB.';
    case 'too_many_rows':
      return 'O arquivo tem mais de 10.000 linhas.';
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
