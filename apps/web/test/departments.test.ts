import { describe, expect, it } from 'vitest';
import { type AuditItem, auditSentence } from '../lib/accounts';
import {
  type Department,
  departmentBotHint,
  departmentBotText,
  departmentLabel,
  departmentsOf,
  fullText,
  keepFilter,
  peopleChips,
  receivesByTurns,
} from '../lib/departments';
import { eventText } from '../lib/format';
import { pt } from './tr';

// 58-inbox-queues: the rules behind the inbox filter, the switch and the lines it writes.

const department = (
  id: string,
  workspaceId: string,
  over: Partial<Department> = {},
): Department => ({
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
const list = [department('Vendas', 'x'), department('Suporte', 'x'), department('Vendas2', 'y')];

describe('the filter (criterion 7)', () => {
  it('offers the departments of the workspace picked, or all', () => {
    expect(departmentsOf(list, 'x').map((q) => q.id)).toEqual(['Vendas', 'Suporte']);
    expect(departmentsOf(list, '')).toHaveLength(3);
  });
  it('keeps a choice that still means something', () => {
    expect(keepFilter('Vendas', list, 'x')).toBe('Vendas');
    expect(keepFilter('Vendas', list, 'y')).toBe('');
    expect(keepFilter('mine', list, 'y')).toBe('mine');
    // a workspace with no departments shows no control, so no hidden filter stays on
    expect(keepFilter('none', list, 'z')).toBe('');
  });
  it('says whose department it is only when more than one workspace is listed', () => {
    const workspaces = [
      { id: 'x', name: 'Padaria' },
      { id: 'y', name: 'Oficina' },
    ];
    const [a] = list as [Department];
    expect(departmentLabel(a, list, workspaces)).toBe('Vendas · Padaria');
    expect(departmentLabel(a, departmentsOf(list, 'x'), workspaces)).toBe('Vendas');
  });
});

describe('receiving (criteria 18, 23)', () => {
  it('shows to members of a department with round-robin, and says when they are full', () => {
    expect(receivesByTurns(list)).toBe(false);
    expect(receivesByTurns([department('a', 'x', { mine: true, autoAssign: false })])).toBe(false);
    const mine = [department('a', 'x', { mine: true, full: true })];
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
  const q = { departmentName: 'Vendas', targetName: 'Ana' };
  expect(eventText(pt, { event: 'department', actorName: 'Bia', ...q })).toBe(
    'Bia transferiu para o setor Vendas',
  );
  expect(eventText(pt, { event: 'assign', ...q })).toBe('Ana recebeu a conversa pelo setor Vendas');
  expect(eventText(pt, { event: 'unattended', ...q })).toContain('voltou para Aguardando');
  const said = (action: string, detail: Record<string, unknown>) =>
    auditSentence(pt, { action, actorName: 'Bia', detail } as unknown as AuditItem);
  expect(said('department.created', { name: 'Vendas', members: ['Ana', 'Rui'] })).toBe(
    'Bia criou o setor Vendas (pessoas: Ana, Rui)',
  );
  expect(said('department.updated', { name: 'Vendas', from: 'Loja' })).toBe(
    'Bia renomeou o setor Loja para Vendas',
  );
  // 75-queue-bot: only a change of the bot says it
  expect(said('department.updated', { name: 'Vendas', bot: 'Lia' })).toBe(
    'Bia alterou o setor Vendas, com o bot Lia',
  );
  expect(said('department.updated', { name: 'Vendas', bot: null })).toMatch(/, sem bot$/);
  expect(said('department.deleted', { name: 'Vendas' })).toBe('Bia excluiu o setor Vendas');
  expect(said('number.department', { label: 'Balcão', departmentName: 'Vendas' })).toContain(
    'no setor Vendas',
  );
  expect(said('number.department', { label: 'Balcão', departmentName: null })).toContain(
    'tirou o número',
  );
});

describe('the bot of a department (75-queue-bot criterion 13)', () => {
  const bot = { id: 'b', name: 'Lia', active: true, entryMode: 'always', entryMinutes: 3 } as const;
  it('says beside the department that it writes to the customer, and when', () => {
    expect(departmentBotText(pt, bot)).toBe('O bot Lia atende o cliente até alguém assumir.');
    expect(departmentBotText(pt, { ...bot, entryMode: 'off_hours' })).toContain('fora do horário');
    expect(departmentBotText(pt, { ...bot, entryMode: 'after_minutes' })).toContain(
      'depois de 3 min',
    );
    expect(departmentBotText(pt, { ...bot, active: false })).toBeNull();
    expect(departmentBotText(pt, null)).toBeNull();
  });
  it('says in the form whose place it takes, and that an off one takes none', () => {
    const numbers = [{ label: 'Loja', bot: 'Triagem' }, { label: 'Balcão' }];
    expect(departmentBotHint(pt, undefined, numbers)).toContain('Opcional');
    const on = departmentBotHint(pt, bot, numbers);
    expect(on).toContain('não recebe mensagem');
    expect(on).toContain('no lugar do bot de: Loja.');
    expect(on).not.toContain('Balcão');
    expect(on).not.toContain('desligado');
    expect(departmentBotHint(pt, { active: false }, [])).toContain('desligado');
  });
  it('is named with the department when it starts, and the limit is said when it does not', () => {
    expect(eventText(pt, { event: 'bot_start', agentName: 'Lia', departmentName: 'Vendas' })).toBe(
      'Bot Lia começou a atender no setor Vendas',
    );
    const end = { event: 'bot_end', agentName: 'Lia', reason: 'handoff', departmentName: 'Vendas' };
    expect(eventText(pt, { ...end, departmentBotLimit: true })).toContain(
      'transferiu para o setor Vendas. Os bots dos setores já atenderam 3 vezes',
    );
  });
});
