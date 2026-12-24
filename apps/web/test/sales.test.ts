import { describe, expect, it } from 'vitest';
import { crmErrorText } from '../lib/crm';
import { moneyInput, moneyLabel, parseMoney } from '../lib/money';
import {
  cardMoveText,
  cardSpot,
  closeDateLabel,
  dealActivityText,
  dealChanges,
  dealCountsText,
  dealListAddress,
  deleteFunnelText,
  keepPlace,
  placeCard,
  salesErrorText,
  salesTabOf,
  stageLabel,
  stageNames,
} from '../lib/sales';
import { pt } from './tr';

// 09-sales presentation helpers (criteria 3, 8, 13, 18, 22, 29).

describe('parseMoney (criterion 8)', () => {
  it('accepts the Brazilian ways of typing an amount', () => {
    for (const s of ['1.234,56', '1234,56', 'R$ 1.234,56', 'r$1234,56']) {
      expect(parseMoney(pt, s)).toEqual({ ok: true, cents: 123456 });
    }
    expect(parseMoney(pt, '1234')).toEqual({ ok: true, cents: 123400 });
    expect(parseMoney(pt, '0,5')).toEqual({ ok: true, cents: 50 });
    expect(parseMoney(pt, '')).toEqual({ ok: true, cents: null });
    expect(parseMoney(pt, '999.999.999,99')).toEqual({ ok: true, cents: 99_999_999_999 });
  });

  it('refuses three decimals, negatives, letters and amounts over the limit', () => {
    for (const s of ['12,345', '-5', 'abc', '1.23', '1.2345,00', '1000000000', '1,2,3']) {
      expect(parseMoney(pt, s)).toEqual({ ok: false });
    }
  });

  it('round-trips with moneyInput', () => {
    for (const cents of [0, 50, 100, 123456]) {
      expect(parseMoney(pt, moneyInput(pt, cents))).toEqual({ ok: true, cents });
    }
    expect(moneyInput(pt, null)).toBe('');
  });
});

describe('moneyLabel (criterion 3)', () => {
  it('formats BRL', () => {
    expect(moneyLabel(pt, 10050)).toBe('R$ 100,50');
    expect(moneyLabel(pt, 123456)).toBe('R$ 1.234,56');
    expect(moneyLabel(pt, 0)).toBe('R$ 0,00');
    expect(moneyLabel(pt, null)).toBe('—');
  });
});

describe('dealActivityText (criterion 22)', () => {
  const a = (action: string, detail: Record<string, unknown>) => ({
    id: '1',
    action,
    actorName: 'Ana',
    detail,
    createdAt: '2026-12-20T10:00:00Z',
  });
  it('writes Portuguese sentences', () => {
    expect(dealActivityText(pt, a('deal.move', { from: 'Novo', to: 'Proposta' }))).toBe(
      'Ana moveu de Novo para Proposta',
    );
    expect(
      dealActivityText(pt, a('deal.status', { from: 'open', to: 'lost', reason: 'preço' })),
    ).toBe('Ana marcou como perdido: preço');
    expect(dealActivityText(pt, a('deal.status', { from: 'open', to: 'won' }))).toBe(
      'Ana marcou como ganho',
    );
    expect(dealActivityText(pt, a('deal.status', { from: 'won', to: 'open' }))).toBe(
      'Ana reabriu o negócio',
    );
    expect(dealActivityText(pt, a('deal.create', { stage: 'Novo' }))).toBe(
      'Ana criou o negócio em Novo',
    );
    expect(
      dealActivityText(
        pt,
        a('deal.update', {
          changes: { valueCents: { from: 100, to: null }, owner: { from: 'Ana', to: 'Dora' } },
        }),
      ),
    ).toBe('Ana alterou valor de R$ 1,00 para vazio; responsável de Ana para Dora');
  });
});

describe('dealChanges (criterion 18)', () => {
  it('sends only what changed', () => {
    const before = { title: 'A', valueCents: 100, ownerId: 'u1', expectedCloseOn: null };
    expect(dealChanges(before, { ...before })).toEqual({});
    expect(dealChanges(before, { ...before, title: ' A ' })).toEqual({});
    expect(dealChanges(before, { ...before, valueCents: null, ownerId: null })).toEqual({
      valueCents: null,
      ownerUserId: null,
    });
  });
});

describe('salesErrorText (criterion 29)', () => {
  it('names the deals to move', () => {
    expect(salesErrorText(pt, 'stage_not_empty', { count: 3 })).toBe(
      'Mova os 3 negócios desta etapa antes de excluí-la.',
    );
    expect(salesErrorText(pt, 'stage_not_empty', { count: 1 })).toBe(
      'Mova o negócio desta etapa antes de excluí-la.',
    );
  });
});

describe('contact deletion refused for deals (criterion 34, review finding 1)', () => {
  it('names the reason', () => {
    expect(crmErrorText(pt, 'contact_has_deals')).toBe(
      'Este contato tem negócios e não pode ser excluído.',
    );
  });
});

// 10-chat-voice-deals criteria 10, 13.
describe('chat deals helpers', () => {
  // 32-chat-deals-ids criteria 2, 3: the open count comes from the server (api test).
  const deal = (id: string, status: 'open' | 'won' = 'open') =>
    ({ id, status, title: id }) as unknown as import('../lib/sales').DealItem;

  it('merges pages 1..n: each deal once, the later copy wins, counts from the last page', async () => {
    const { mergeDealPages } = await import('../lib/sales');
    // "b" moved from page 2 to page 1 between the two fetches, and was won meanwhile
    const merged = mergeDealPages([
      { items: [deal('a'), deal('b')], total: 4, openTotal: 4 },
      { items: [deal('b', 'won'), deal('c'), deal('d')], total: 4, openTotal: 3 },
    ]);
    expect(merged.items.map((d) => `${d.id}:${d.status}`)).toEqual([
      'a:open',
      'b:won',
      'c:open',
      'd:open',
    ]);
    expect(merged).toMatchObject({ total: 4, openTotal: 3 });
    expect(mergeDealPages([])).toEqual({ items: [], total: 0, openTotal: 0 });
  });

  it('a reload lists only what the server has now (a deleted deal is gone)', async () => {
    const { mergeDealPages } = await import('../lib/sales');
    const merged = mergeDealPages([{ items: [deal('a')], total: 1, openTotal: 1 }]);
    expect(merged.items.map((d) => d.id)).toEqual(['a']);
  });

  it('shows "Load more" only while fewer deals are listed than the total', async () => {
    const { hasMoreDeals } = await import('../lib/sales');
    expect(hasMoreDeals({ items: new Array(50), total: 55 })).toBe(true);
    expect(hasMoreDeals({ items: new Array(55), total: 55 })).toBe(false);
    expect(hasMoreDeals({ items: [], total: 0 })).toBe(false);
  });

  it('links the funnel by workspace and contact id', async () => {
    const { funnelHref } = await import('../lib/sales');
    expect(funnelHref('k1', 'c1')).toBe('/sales?workspaceId=k1&contact=c1');
    // 63-sales-pipelines criterion 5a
    expect(funnelHref('k1', 'c1', 'p1')).toBe('/sales?workspaceId=k1&contact=c1&pipeline=p1');
  });

  it('starts on the address workspace only when it is one of the user workspaces', async () => {
    const { initialWorkspace } = await import('../lib/sales');
    const mine = [{ id: 'a' }, { id: 'b' }];
    expect(initialWorkspace(mine, 'b')).toBe('b');
    expect(initialWorkspace(mine, 'zz')).toBe('a');
    expect(initialWorkspace(mine, undefined)).toBe('a');
    expect(initialWorkspace([], 'b')).toBe('');
  });
});

describe('the tabs of Sales (111-deal-actions criterion 12)', () => {
  it('opens the one of the address, and the board for anything else', () => {
    expect(['closed', 'lost', 'open', 'x', undefined].map(salesTabOf)).toEqual([
      'closed',
      'lost',
      'open',
      'open',
      'open',
    ]);
  });
  it('goes back to where the deal is listed', () => {
    for (const [status, tab] of [
      ['open', 'open'],
      ['won', 'closed'],
      ['lost', 'lost'],
    ] as const) {
      const to = new URL(dealListAddress(status), 'http://x').searchParams.get('tab');
      expect(salesTabOf(to ?? undefined)).toBe(tab);
    }
  });
});

describe('placeCard and cardSpot (48-screen-layout criteria 34, 35)', () => {
  const card = (id: string, v: number | null = 100) =>
    ({ id, title: id, valueCents: v, stage: { id: 's1', name: 'Novo' } }) as never;
  const board = {
    pipeline: { id: 'p', name: 'Funil' },
    stages: [
      {
        id: 's1',
        name: 'Novo',
        count: 3,
        valueCents: 300,
        items: [card('a'), card('b'), card('c')],
        hasMore: false,
      },
      {
        id: 's2',
        name: 'Proposta',
        count: 1,
        valueCents: 50,
        items: [card('d', 50)],
        hasMore: false,
      },
    ],
  } as never;

  it('moves inside a stage without touching counts', () => {
    const next = placeCard(board, 'a', 's1', 2);
    expect(next.stages[0]?.items.map((i) => i.id)).toEqual(['b', 'c', 'a']);
    expect(next.stages[0]?.count).toBe(3);
    expect(cardSpot(next, 'a')).toEqual({ stageId: 's1', col: 0, index: 2, after: 'c' });
  });

  it('moves to another stage at an index, with counts and totals', () => {
    const next = placeCard(board, 'b', 's2', 0);
    expect(next.stages[0]?.items.map((i) => i.id)).toEqual(['a', 'c']);
    expect(next.stages[1]?.items.map((i) => i.id)).toEqual(['b', 'd']);
    expect(next.stages[0]?.valueCents).toBe(200);
    expect(next.stages[1]?.count).toBe(2);
    expect(next.stages[1]?.items[0]?.stage).toEqual({ id: 's2', name: 'Proposta' });
    expect(cardSpot(next, 'b')).toEqual({ stageId: 's2', col: 1, index: 0, after: null });
    expect(cardSpot(next, 'zz')).toBeNull();
  });

  it('announces the place without gendered words', () => {
    expect(cardMoveText(pt, 'Bolo', 'Proposta', 0, 3)).toBe(
      'Movendo Bolo. Etapa Proposta, posição 1 de 3.',
    );
  });
});

describe('several funnels, dates and deal fields (63-sales-pipelines)', () => {
  const funnel = (id: string, isDefault: boolean) => ({
    id,
    name: `F ${id}`,
    isDefault,
    stages: [
      { id: `${id}1`, name: 'Novo' },
      { id: `${id}2`, name: 'Proposta' },
    ],
  });
  const both = [funnel('a', false), funnel('b', true)];
  const row = (action: string, detail: Record<string, unknown>) =>
    dealActivityText(pt, { id: '1', action, actorName: 'Ana', detail, createdAt: '' });

  it('names the funnel only in a workspace with several (1, 7)', () => {
    const d = { stage: { id: 'a1', name: 'Novo' }, pipeline: funnel('a', true) };
    expect(stageLabel(d, false)).toBe('Novo');
    expect(stageLabel(d, true)).toBe('F a · Novo');
    expect(stageNames([funnel('a', true)])).toEqual({ a1: 'Novo', a2: 'Proposta' });
    expect(stageNames(both).b2).toBe('F b · Proposta');
  });

  it('a new deal keeps its funnel and stage while they exist (8, 10)', () => {
    expect(keepPlace(both, {})).toEqual({ pipelineId: 'b', stageId: 'b1' });
    expect(keepPlace(both, { pipelineId: 'a' })).toEqual({ pipelineId: 'a', stageId: 'a1' });
    expect(keepPlace(both, { pipelineId: 'a', stageId: 'a2' })).toEqual({
      pipelineId: 'a',
      stageId: 'a2',
    });
    expect(keepPlace(both, { pipelineId: 'gone', stageId: 'x' })).toEqual({
      pipelineId: 'b',
      stageId: 'b1',
    });
    expect(keepPlace([], { pipelineId: 'a' })).toEqual({ pipelineId: '', stageId: '' });
  });

  it('says the date, and that it has passed, in words (9)', () => {
    expect(closeDateLabel(pt, { expectedCloseOn: '2027-02-28', late: false })).toBe(
      'Previsão: 28/02/2027',
    );
    expect(closeDateLabel(pt, { expectedCloseOn: '2027-02-28', late: true })).toBe(
      'Atrasado, previsto para 28/02/2027',
    );
    expect(closeDateLabel(pt, { expectedCloseOn: null, late: false })).toBe('');
  });

  it('writes the history of funnels, dates and fields (6, 9, 13)', () => {
    expect(row('deal.create', { stage: 'Novo', pipeline: 'Pós-venda' })).toBe(
      'Ana criou o negócio em Novo (funil Pós-venda)',
    );
    expect(
      row('deal.move', { from: 'Novo', to: 'Novo', fromPipeline: 'Vendas', toPipeline: 'Pós' }),
    ).toBe('Ana moveu de Novo (funil Vendas) para Novo (funil Pós)');
    expect(
      row('deal.update', { changes: { expectedCloseOn: { from: null, to: '2027-02-28' } } }),
    ).toBe('Ana alterou previsão de fechamento de vazio para 28/02/2027');
    const field = (type: string, from: unknown, to: unknown) =>
      row('deal.update', { field: 'Título', type, from, to });
    expect(field('text', null, 'C-1')).toBe('Ana alterou o campo "Título" de vazio para C-1');
    expect(field('date', '2027-02-28', null)).toBe(
      'Ana alterou o campo "Título" de 28/02/2027 para vazio',
    );
    expect(field('select', 'A', 'B')).toBe('Ana alterou o campo "Título" de A para B');
    expect(field('money', null, 1234.5).replace(/\u00a0/g, ' ')).toContain('R$ 1.234,50');
  });

  it('says why a funnel is not deleted, and which bots use it (4, 4a)', () => {
    expect(dealCountsText(pt, { open: 2, won: 1, lost: 3 })).toBe(
      '2 negócios abertos, 1 ganho e 3 perdidos',
    );
    expect(dealCountsText(pt, { open: 0, won: 1, lost: 0 })).toBe('1 negócio ganho');
    expect(dealCountsText(pt, { open: 0, won: 0, lost: 0 })).toBe('');
    expect(salesErrorText(pt, 'pipeline_not_empty', { open: 1 })).toBe(
      'Este funil tem 1 negócio aberto. Mova ou exclua esses negócios antes de excluir o funil.',
    );
    expect(deleteFunnelText(pt, 'Pós', [])).toBe('Excluir o funil "Pós" e as etapas dele?');
    expect(deleteFunnelText(pt, 'Pós', ['A', 'B'])).toContain(
      'Bots que criam negócios nele: A, B.',
    );
  });

  it('has its own text for each limit and refusal', () => {
    const limits = ['stages', 'pipelines', 'fields'].map((limit) =>
      salesErrorText(pt, 'limit_reached', { limit }),
    );
    expect(new Set(limits).size).toBe(3);
    const generic = salesErrorText(pt, undefined);
    for (const code of [
      'pipeline_exists',
      'default_pipeline',
      'pipeline_not_found',
      'invalid_pipeline',
      'stage_gone',
      'invalid_field',
      'field_exists',
    ]) {
      expect(salesErrorText(pt, code)).not.toBe(generic);
    }
  });
});
