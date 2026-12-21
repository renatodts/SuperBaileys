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
  /** Open deals over every page; the chat's "Negócios" number (32-chat-deals-ids 1). */
  openTotal: number;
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

/** Filters that differ from the board's default (open deals of everyone), for "Filtros · n" (48-screen-layout 20). */
export function salesFilterCount(f: { status: DealStatus; mine: boolean }): number {
  return (f.status !== 'open' ? 1 : 0) + (f.mine ? 1 : 0);
}

export const salesFiltersLabel = (n: number) => (n > 0 ? `Filtros · ${n}` : 'Filtros');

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
    // 41-base-components criterion 4 (AD-057)
    case 'order_changed':
      return 'A lista mudou enquanto você movia o item. Confira a ordem e tente de novo.';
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

/** A card drop the api refused (48-screen-layout criterion 34). */
export const CARD_MOVE_ERROR = 'Não foi possível mover o negócio.';
export const CARD_ORDER_CHANGED = 'A ordem mudou. Tente de novo.';

/**
 * The board with a card placed at `index` of a stage (48-screen-layout criteria 34, 35): the
 * index counts the stage's other cards. Counts and totals follow a change of stage.
 */
export function placeCard(board: Board, dealId: string, toStageId: string, index: number): Board {
  const from = board.stages.find((s) => s.items.some((i) => i.id === dealId));
  const card = from?.items.find((i) => i.id === dealId);
  const to = board.stages.find((s) => s.id === toStageId);
  if (!from || !card || !to) return board;
  const same = from.id === to.id;
  const value = card.valueCents ?? 0;
  const moved = same ? card : { ...card, stage: { id: to.id, name: to.name } };
  return {
    ...board,
    stages: board.stages.map((s) => {
      if (s.id !== from.id && s.id !== to.id) return s;
      let items = s.items.filter((i) => i.id !== dealId);
      if (s.id === to.id) {
        const at = Math.max(0, Math.min(index, items.length));
        items = [...items.slice(0, at), moved, ...items.slice(at)];
      }
      if (same) return { ...s, items };
      const sign = s.id === to.id ? 1 : -1;
      return { ...s, items, count: s.count + sign, valueCents: s.valueCents + sign * value };
    }),
  };
}

/** Where a card is on the board: its stage, index, and the card before it (the api's `after`). */
export function cardSpot(
  board: Board,
  dealId: string,
): { stageId: string; col: number; index: number; after: string | null } | null {
  for (const [col, s] of board.stages.entries()) {
    const index = s.items.findIndex((i) => i.id === dealId);
    if (index >= 0) return { stageId: s.id, col, index, after: s.items[index - 1]?.id ?? null };
  }
  return null;
}

/** The live region while a card is picked with the keys (criterion 35), without gendered words. */
export function cardMoveText(title: string, stage: string, index: number, count: number): string {
  return `Movendo ${title}. Etapa ${stage}, posição ${index + 1} de ${count}.`;
}

/**
 * A contact's deal list from pages 1..n fetched together (32-chat-deals-ids criteria 2, 3): each
 * deal once, the copy from the later page winning, at that later place, so a deal that moved
 * between pages while they were fetched is neither lost nor listed twice. The counts are the last
 * page's. The caller replaces its list with this, so a deleted deal is gone.
 */
export function mergeDealPages(pages: Pick<DealPage, 'items' | 'total' | 'openTotal'>[]): {
  items: DealItem[];
  total: number;
  openTotal: number;
} {
  const byId = new Map<string, DealItem>();
  for (const p of pages) {
    for (const d of p.items) {
      byId.delete(d.id);
      byId.set(d.id, d);
    }
  }
  const last = pages[pages.length - 1];
  return { items: [...byId.values()], total: last?.total ?? 0, openTotal: last?.openTotal ?? 0 };
}

/** Whether "Carregar mais" shows under a contact's deals (32-chat-deals-ids criterion 2). */
export function hasMoreDeals(list: { items: unknown[]; total: number }): boolean {
  return list.items.length < list.total;
}

/** "Ver todos no funil": Vendas on the conversation's company, filtered by the contact's id (13). */
export function funnelHref(companyId: string, contactId: string): string {
  return `/sales?${new URLSearchParams({ companyId, contact: contactId })}`;
}

/** The Vendas page's starting company: the address's, when it is one of the user's (13). */
export function initialCompany(companies: { id: string }[], wanted: string | undefined): string {
  return companies.find((c) => c.id === wanted)?.id ?? companies[0]?.id ?? '';
}
