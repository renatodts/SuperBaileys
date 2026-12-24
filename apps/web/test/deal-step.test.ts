import { describe, expect, it } from 'vitest';
import {
  blankStep,
  cleanFlow,
  type DealStep,
  type Flow,
  removeStep,
  unreachableSteps,
} from '../lib/bots';
import { connect, disconnect, outputsOf, previewOf } from '../lib/canvas';
import { dealEventText, dealFunnel, simDealText, withFunnel, withStage } from '../lib/deal-step';
import type { Funnel } from '../lib/sales';
import { pt } from './tr';

// 57-flow-deal-step: the "Deal" block on the canvas and its words (criteria 1, 2, 12, 13).

const names = {
  agents: {},
  flows: {},
  tags: {},
  stages: { s1: 'Proposta' },
  pipelines: { p1: 'Pós-venda' },
  departments: {},
};
const deal = (over: Partial<DealStep> = {}): DealStep => ({
  type: 'deal',
  title: { from: 'text', text: 'Pedido' },
  ...over,
});
const flow = (step: DealStep): Flow => ({
  version: 2,
  start: 'd',
  steps: { d: step, m: { type: 'message', text: 'oi' } },
});

describe('the block (1)', () => {
  it('has one optional output, connected, cleared and followed', () => {
    expect(outputsOf(pt, blankStep('deal'))).toMatchObject([{ handle: 'next', required: false }]);
    const linked = connect(flow(deal()), 'd', 'next', 'm');
    expect(linked.steps.d).toMatchObject({ next: 'm' });
    expect(unreachableSteps(linked)).toEqual([]);
    expect(disconnect(linked, 'd', 'next').steps.d).toEqual(deal());
    expect(removeStep(linked, 'm').steps.d).toEqual(deal());
  });

  it('shows title and stage', () => {
    expect(previewOf(pt, deal(), names)).toBe('Pedido');
    expect(previewOf(pt, deal({ stage: { from: 'stage', id: 's1' } }), names)).toBe(
      'Pedido · Proposta',
    );
    expect(previewOf(pt, deal({ stage: { from: 'stage', id: 'x' } }), names)).toContain(
      'Etapa não encontrada',
    );
    expect(previewOf(pt, deal({ title: { from: 'ai' }, stage: { from: 'ai' } }), names)).toBe(
      'Título pela IA · etapa pela IA',
    );
    // the funnel, unless the picked stage already names it (63-sales-pipelines criterion 15)
    expect(previewOf(pt, deal({ pipelineId: 'p1' }), names)).toBe('Pedido · Pós-venda');
    expect(
      previewOf(pt, deal({ pipelineId: 'p1', stage: { from: 'stage', id: 's1' } }), names),
    ).toBe('Pedido · Proposta');
    expect(previewOf(pt, deal({ pipelineId: 'x' }), names)).toBe('Pedido · Funil não encontrado');
  });
});

describe('the funnel of the step (63-sales-pipelines criteria 15, 16)', () => {
  const funnel = (id: string, isDefault: boolean): Funnel => ({
    id,
    name: id,
    isDefault,
    stages: [
      { id: `${id}1`, name: 'Novo' },
      { id: `${id}2`, name: 'Proposta' },
    ],
  });
  const a = funnel('a', true);
  const b = funnel('b', false);
  const at = (id: string) => ({ stage: { from: 'stage' as const, id } });

  it('is the one named, else the picked stage says it, else the default', () => {
    expect(dealFunnel(deal({ pipelineId: 'b' }), [a, b])).toBe('b');
    expect(dealFunnel(deal(at('b1')), [a, b])).toBe('b');
    expect(dealFunnel(deal(), [a, b])).toBe('');
  });

  it('a picked stage never stays with another or a deleted funnel', () => {
    expect(withFunnel(deal({ ...at('a1'), pipelineId: 'a' }), 'b')).toEqual(
      deal({ pipelineId: 'b' }),
    );
    expect(withFunnel(deal({ stage: { from: 'ai' } }), 'b')).toEqual(
      deal({ stage: { from: 'ai' }, pipelineId: 'b' }),
    );
    expect(withStage(deal({ pipelineId: 'gone' }), 'a2', [a])).toEqual(deal(at('a2')));
    expect(withStage(deal({ pipelineId: 'gone' }), 'a2', [a, b])).toEqual(
      deal({ ...at('a2'), pipelineId: 'a' }),
    );
  });

  it('leaving a picked stage keeps its funnel, and a step on the default goes on following it', () => {
    expect(withStage(deal(at('b2')), '$text', [a, b])).toEqual(
      deal({ pipelineId: 'b', stage: { from: 'text', text: '' } }),
    );
    expect(withStage(withStage(deal(), 'a2', [a, b]), '', [a, b])).toEqual(deal());
  });
});

describe('what is sent (2)', () => {
  const sent = (s: DealStep) => cleanFlow(flow(s)).steps.d;
  it('drops blank optional fields and an agent no field uses', () => {
    expect(
      sent(
        deal({
          title: { from: 'text', text: ' a ' },
          value: { from: 'text', text: ' ' },
          stage: { from: 'text', text: '' },
          agentId: 'ag',
          pipelineId: '',
          next: '',
        }),
      ),
    ).toEqual({ type: 'deal', title: { from: 'text', text: 'a' } });
  });
  it('keeps the agent while a field uses the AI', () => {
    const s = deal({ value: { from: 'ai', about: ' ' }, agentId: 'ag', next: 'm' });
    expect(sent(s)).toEqual({ ...s, value: { from: 'ai' } });
  });
});

describe('the words (12, 13)', () => {
  it('says what was created, what was left out, or why not', () => {
    expect(
      dealEventText(pt, { title: 'Fone', stage: 'Novo', valueCents: 34990, notes: ['stage'] }),
    ).toBe(
      'criou o negócio Fone na etapa Novo, R$ 349,90 (etapa não encontrada, foi usada a primeira)',
    );
    expect(dealEventText(pt, { title: 'Fone', skipped: 'duplicate' })).toBe(
      'não criou o negócio Fone: o cliente já tem um negócio aberto com este título',
    );
    expect(
      simDealText(pt, { title: 'Fone', stage: 'Novo', valueCents: null, notes: ['ai_timeout'] }),
    ).toBe('Criaria o negócio Fone na etapa Novo (a IA não respondeu)');
  });
  it('names the funnel in a workspace with several, and one that is gone (63-sales-pipelines 15, 19)', () => {
    const d = { title: 'Fone', stage: 'Novo', pipeline: 'Pós-venda', valueCents: null };
    expect(simDealText(pt, { ...d, notes: [] })).toBe(
      'Criaria o negócio Fone na etapa Novo do funil Pós-venda',
    );
    expect(dealEventText(pt, { title: 'Fone', stage: 'Novo', notes: ['pipeline'] })).toBe(
      'criou o negócio Fone na etapa Novo (funil não encontrado, foi usado o padrão)',
    );
  });
});
