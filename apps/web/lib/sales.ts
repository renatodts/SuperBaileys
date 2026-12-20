// Sales funnel (09-sales) browser-side types and presentation helpers. Rules stay in the api.

export type DealStatus = 'open' | 'won' | 'lost';

export interface DealItem {
  id: string;
  title: string;
  valueCents: number | null;
  status: DealStatus;
  stage: { id: string; name: string };
  contact: { id: string; name: string | null; phone: string | null };
  owner: { id: string; name: string } | null;
  conversationId: string | null;
  updatedAt: string;
  closedAt: string | null;
}

export interface BoardStage {
  id: string;
  name: string;
  position: number;
  count: number;
  valueCents: number;
  items: DealItem[];
  hasMore: boolean;
}

export interface Board {
  company: { id: string; name: string };
  pipeline: { id: string; name: string };
  stages: BoardStage[];
  canManage: boolean;
}

export interface DealPage {
  items: DealItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface DealDetail extends Omit<DealItem, 'owner'> {
  company: { id: string; name: string };
  owner: { id: string; name: string; active: boolean } | null;
  lostReason: string | null;
  createdAt: string;
  stages: { id: string; name: string }[];
  assignees: { id: string; name: string }[];
  canDelete: boolean;
}

export interface DealActivity {
  id: string;
  action: string;
  actorName: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

export const STATUS_FILTERS: { id: DealStatus; label: string }[] = [
  { id: 'open', label: 'Abertos' },
  { id: 'won', label: 'Ganhos' },
  { id: 'lost', label: 'Perdidos' },
];

export const DEAL_STATUS_LABEL: Record<DealStatus, string> = {
  open: 'Aberto',
  won: 'Ganho',
  lost: 'Perdido',
};

export const VALUE_MAX_CENTS = 99_999_999_999;

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

/** "R$ 1.234,56" (criterion 3); no value shows a dash. */
export function moneyLabel(cents: number | null): string {
  if (cents === null) return '—';
  return brl.format(cents / 100).replace(/\u00a0/g, ' ');
}

/** The value as typed in the form: "1234,56", or '' for none. */
export function moneyInput(cents: number | null): string {
  if (cents === null) return '';
  const reais = Math.floor(cents / 100);
  const rest = cents % 100;
  return rest === 0 ? String(reais) : `${reais},${String(rest).padStart(2, '0')}`;
}

/**
 * Parses a BRL amount typed by a person into cents (criterion 8): "1.234,56", "1234,56", "1234"
 * and "R$ 1.234,56" are 123456; '' is null (no value); anything else (three decimals, a
 * negative, letters, over R$ 999.999.999,99) is an error.
 */
export function parseMoney(raw: string): { ok: true; cents: number | null } | { ok: false } {
  const s = raw.replace(/^\s*R\$\s*/i, '').trim();
  if (s === '') return { ok: true, cents: null };
  const m = /^(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?$/.exec(s);
  if (!m) return { ok: false };
  const reais = Number((m[1] ?? '').replace(/\./g, ''));
  const frac = (m[2] ?? '').padEnd(2, '0');
  const cents = reais * 100 + Number(frac || '0');
  if (!Number.isSafeInteger(cents) || cents > VALUE_MAX_CENTS) return { ok: false };
  return { ok: true, cents };
}

const statusWord = (s: unknown) =>
  s === 'won' ? 'ganho' : s === 'lost' ? 'perdido' : s === 'open' ? 'aberto' : String(s);

const FIELD_LABEL: Record<string, string> = {
  title: 'título',
  valueCents: 'valor',
  owner: 'responsável',
  conversation: 'conversa',
  lostReason: 'motivo da perda',
};

function changeValue(field: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return 'vazio';
  if (field === 'valueCents') return moneyLabel(Number(v));
  if (field === 'conversation') return 'conversa';
  return String(v);
}

/** One history line in Portuguese (criterion 22). */
export function dealActivityText(a: DealActivity): string {
  const d = a.detail;
  switch (a.action) {
    case 'deal.create':
      return `${a.actorName} criou o negócio em ${String(d.stage ?? '')}`;
    case 'deal.move':
      return `${a.actorName} moveu de ${String(d.from ?? '')} para ${String(d.to ?? '')}`;
    case 'deal.status': {
      if (d.to === 'open') return `${a.actorName} reabriu o negócio`;
      const reason = d.reason ? `: ${String(d.reason)}` : '';
      return `${a.actorName} marcou como ${statusWord(d.to)}${reason}`;
    }
    case 'deal.update': {
      const changes = (d.changes ?? {}) as Record<string, { from: unknown; to: unknown }>;
      const parts = Object.entries(changes).map(
        ([k, c]) =>
          `${FIELD_LABEL[k] ?? k} de ${changeValue(k, c.from)} para ${changeValue(k, c.to)}`,
      );
      return `${a.actorName} alterou ${parts.join('; ')}`;
    }
    case 'deal.delete':
      return `${a.actorName} excluiu o negócio`;
    default:
      return `${a.actorName}: ${a.action}`;
  }
}

/** The api's error codes as the funnel screens show them. */
export function salesErrorText(code: string | undefined, body?: Record<string, unknown>): string {
  switch (code) {
    case 'invalid_owner':
      return 'Escolha um responsável que atende esta empresa.';
    case 'invalid_conversation':
      return 'A conversa não é deste contato.';
    case 'invalid_stage':
      return 'Essa etapa não existe mais. Recarregue a página.';
    case 'invalid_transition':
      return 'Reabra o negócio antes de mudar o resultado.';
    case 'stage_exists':
      return 'Já existe uma etapa com esse nome.';
    case 'stage_not_empty': {
      const n = Number(body?.count ?? 0);
      return n === 1
        ? 'Mova o negócio desta etapa antes de excluí-la.'
        : `Mova os ${n} negócios desta etapa antes de excluí-la.`;
    }
    case 'last_stage':
      return 'O funil precisa de pelo menos uma etapa.';
    case 'limit_reached':
      return 'O funil já tem o máximo de 20 etapas.';
    case 'forbidden':
      return 'Só administradores podem fazer isso.';
    case 'not_found':
      return 'Não encontrado. Ele pode ter sido excluído.';
    case 'invalid_request':
      return 'Confira os dados e tente de novo.';
    default:
      return 'Algo deu errado. Tente de novo.';
  }
}

/** What a deal form changed, so a save sends only those fields (criterion 18). */
export function dealChanges(
  before: { title: string; valueCents: number | null; ownerId: string | null },
  after: { title: string; valueCents: number | null; ownerId: string | null },
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (after.title.trim() !== before.title) out.title = after.title;
  if (after.valueCents !== before.valueCents) out.valueCents = after.valueCents;
  if (after.ownerId !== before.ownerId) out.ownerUserId = after.ownerId;
  return out;
}

/** The board after a card moved, before the api answers (criterion 13). */
export function moveCard(board: Board, dealId: string, toStageId: string): Board {
  const from = board.stages.find((s) => s.items.some((i) => i.id === dealId));
  const card = from?.items.find((i) => i.id === dealId);
  if (!from || !card || from.id === toStageId) return board;
  const value = card.valueCents ?? 0;
  return {
    ...board,
    stages: board.stages.map((s) => {
      if (s.id === from.id) {
        return {
          ...s,
          items: s.items.filter((i) => i.id !== dealId),
          count: s.count - 1,
          valueCents: s.valueCents - value,
        };
      }
      if (s.id === toStageId) {
        const moved = { ...card, stage: { id: s.id, name: s.name } };
        return {
          ...s,
          items: [moved, ...s.items],
          count: s.count + 1,
          valueCents: s.valueCents + value,
        };
      }
      return s;
    }),
  };
}

/** The number on the chat's "Negócios" button: the contact's open deals (10: criterion 10). */
export function openDealCount(items: Pick<DealItem, 'status'>[]): number {
  return items.filter((d) => d.status === 'open').length;
}

/** "Ver todos no funil": Vendas on the conversation's company, filtered by the contact's id (13). */
export function funnelHref(companyId: string, contactId: string): string {
  return `/sales?${new URLSearchParams({ companyId, contact: contactId })}`;
}

/** The Vendas page's starting company: the address's, when it is one of the user's (13). */
export function initialCompany(companies: { id: string }[], wanted: string | undefined): string {
  return companies.find((c) => c.id === wanted)?.id ?? companies[0]?.id ?? '';
}
