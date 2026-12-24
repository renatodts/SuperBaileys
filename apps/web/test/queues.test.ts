import { describe, expect, it } from 'vitest';
import { type AuditItem, auditSentence } from '../lib/accounts';
import { eventText } from '../lib/format';
import {
  fullText,
  keepFilter,
  peopleChips,
  type Queue,
  queueBotHint,
  queueBotText,
  queueLabel,
  queuesOf,
  receivesByTurns,
} from '../lib/queues';
import { pt } from './tr';

// 58-inbox-queues: the rules behind the inbox filter, the switch and the lines it writes.

const queue = (id: string, workspaceId: string, over: Partial<Queue> = {}): Queue => ({
  id,
  workspaceId,
  name: id,
  autoAssign: true,
  maxOpen: 20,
  members: [],
  numbers: [],
  bot: null,
  mine: false,
  full: false,
  ...over,
});
const list = [queue('Vendas', 'x'), queue('Suporte', 'x'), queue('Vendas2', 'y')];

describe('the filter (criterion 7)', () => {
  it('offers the queues of the workspace picked, or all', () => {
    expect(queuesOf(list, 'x').map((q) => q.id)).toEqual(['Vendas', 'Suporte']);
    expect(queuesOf(list, '')).toHaveLength(3);
  });
  it('keeps a choice that still means something', () => {
    expect(keepFilter('Vendas', list, 'x')).toBe('Vendas');
    expect(keepFilter('Vendas', list, 'y')).toBe('');
    expect(keepFilter('mine', list, 'y')).toBe('mine');
    // a workspace with no queues shows no control, so no hidden filter stays on
    expect(keepFilter('none', list, 'z')).toBe('');
  });
  it('says whose queue it is only when more than one workspace is listed', () => {
    const workspaces = [
      { id: 'x', name: 'Padaria' },
      { id: 'y', name: 'Oficina' },
    ];
    const [a] = list as [Queue];
    expect(queueLabel(a, list, workspaces)).toBe('Vendas · Padaria');
    expect(queueLabel(a, queuesOf(list, 'x'), workspaces)).toBe('Vendas');
  });
});

describe('receiving (criteria 18, 23)', () => {
  it('shows to members of a queue with round-robin, and says when they are full', () => {
    expect(receivesByTurns(list)).toBe(false);
    expect(receivesByTurns([queue('a', 'x', { mine: true, autoAssign: false })])).toBe(false);
    const mine = [queue('a', 'x', { mine: true, full: true })];
    expect(receivesByTurns(mine)).toBe(true);
    expect(fullText(pt, mine, true)).toContain('limite');
    expect(fullText(pt, mine, false)).toContain('não recebe');
    expect(fullText(pt, list, true)).toBeNull();
  });
});

it('two people with one name can both be picked', () => {
  const chips = peopleChips([
    { id: '1', name: 'Ana' },
    { id: '2', name: 'ana' },
  ]);
  expect(chips).toEqual([
    { id: '1', label: 'Ana' },
    { id: '2', label: 'ana (2)' },
  ]);
});

it('timeline and audit say what happened (criteria 2, 5, 16, 20)', () => {
  const q = { queueName: 'Vendas', targetName: 'Ana' };
  expect(eventText(pt, { event: 'queue', actorName: 'Bia', ...q })).toBe(
    'Bia transferiu para a fila Vendas',
  );
  expect(eventText(pt, { event: 'assign', ...q })).toBe('Ana recebeu a conversa pela fila Vendas');
  expect(eventText(pt, { event: 'unattended', ...q })).toContain('voltou para a fila');
  const said = (action: string, detail: Record<string, unknown>) =>
    auditSentence(pt, { action, actorName: 'Bia', detail } as unknown as AuditItem);
  expect(said('queue.created', { name: 'Vendas', members: ['Ana', 'Rui'] })).toBe(
    'Bia criou a fila Vendas (pessoas: Ana, Rui)',
  );
  expect(said('queue.updated', { name: 'Vendas', from: 'Loja' })).toBe(
    'Bia renomeou a fila Loja para Vendas',
  );
  // 75-queue-bot: only a change of the bot says it
  expect(said('queue.updated', { name: 'Vendas', bot: 'Lia' })).toBe(
    'Bia alterou a fila Vendas, com o bot Lia',
  );
  expect(said('queue.updated', { name: 'Vendas', bot: null })).toMatch(/, sem bot$/);
  expect(said('queue.deleted', { name: 'Vendas' })).toBe('Bia excluiu a fila Vendas');
  expect(said('number.queue', { label: 'Balcão', queueName: 'Vendas' })).toContain(
    'na fila Vendas',
  );
  expect(said('number.queue', { label: 'Balcão', queueName: null })).toContain('tirou o número');
});

describe('the bot of a queue (75-queue-bot criterion 13)', () => {
  const bot = { id: 'b', name: 'Lia', active: true, entryMode: 'always', entryMinutes: 3 } as const;
  it('says beside the queue that it writes to the customer, and when', () => {
    expect(queueBotText(pt, bot)).toBe('O bot Lia atende o cliente até alguém assumir.');
    expect(queueBotText(pt, { ...bot, entryMode: 'off_hours' })).toContain('fora do horário');
    expect(queueBotText(pt, { ...bot, entryMode: 'after_minutes' })).toContain('depois de 3 min');
    expect(queueBotText(pt, { ...bot, active: false })).toBeNull();
    expect(queueBotText(pt, null)).toBeNull();
  });
  it('says in the form whose place it takes, and that an off one takes none', () => {
    const numbers = [{ label: 'Loja', bot: 'Triagem' }, { label: 'Balcão' }];
    expect(queueBotHint(pt, undefined, numbers)).toContain('Opcional');
    const on = queueBotHint(pt, bot, numbers);
    expect(on).toContain('não recebe mensagem');
    expect(on).toContain('no lugar do bot de: Loja.');
    expect(on).not.toContain('Balcão');
    expect(on).not.toContain('desligado');
    expect(queueBotHint(pt, { active: false }, [])).toContain('desligado');
  });
  it('is named with the queue when it starts, and the limit is said when it does not', () => {
    expect(eventText(pt, { event: 'bot_start', agentName: 'Lia', queueName: 'Vendas' })).toBe(
      'Bot Lia começou a atender na fila Vendas',
    );
    const end = { event: 'bot_end', agentName: 'Lia', reason: 'handoff', queueName: 'Vendas' };
    expect(eventText(pt, { ...end, queueBotLimit: true })).toContain(
      'transferiu para a fila Vendas. Os bots das filas já atenderam 3 vezes',
    );
  });
});
