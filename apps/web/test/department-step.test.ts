import { describe, expect, it } from 'vitest';
import { blankStep, cleanFlow, endText, type Flow, type Step } from '../lib/bots';
import { outputsOf, previewOf, stepPalette } from '../lib/canvas';
import { eventText } from '../lib/format';
import { pt } from './tr';

// 74-flow-queue-step: the "Transfer to department" block and the words that name the department.

const names = {
  agents: {},
  flows: {},
  tags: {},
  stages: {},
  pipelines: {},
  departments: { q1: 'Suporte' },
};

describe('the block (1)', () => {
  it('is offered, has no output and shows its department', () => {
    expect(stepPalette(pt)).toContainEqual({ type: 'department', label: 'Transferir para setor' });
    const blank = blankStep('department');
    expect(outputsOf(pt, blank)).toEqual([]);
    expect(previewOf(pt, blank, names)).toBe('');
    expect(previewOf(pt, { type: 'department', departmentId: 'q1' }, names)).toBe('Suporte');
    expect(previewOf(pt, { type: 'department', departmentId: 'x' }, names)).toBe(
      'Setor não encontrado',
    );
  });
});

describe('what is sent (2, 3)', () => {
  const sent = (s: Step) => cleanFlow({ version: 2, start: 'a', steps: { a: s } } as Flow).steps.a;
  it('drops a blank message and an AI chat with no department', () => {
    expect(sent({ type: 'department', departmentId: 'q1', text: ' ' })).toEqual({
      type: 'department',
      departmentId: 'q1',
    });
    const ai = { type: 'ai', agentId: 'a', goal: 'g', routes: [] } as Step;
    expect(sent({ ...ai, departmentId: '' } as Step)).toEqual(ai);
    expect(sent({ ...ai, departmentId: 'q1' } as Step)).toEqual({ ...ai, departmentId: 'q1' });
  });
});

describe('the words (5, 10, 11)', () => {
  it('name the department, or say that it no longer exists', () => {
    expect(endText(pt, 'handoff', { departmentName: 'Suporte' })).toBe(
      'transferiu para o setor Suporte',
    );
    expect(endText(pt, 'idle', { departmentName: 'Suporte' })).toMatch(/, setor Suporte$/);
    expect(endText(pt, 'handoff', { departmentGone: true })).toMatch(
      /, o setor escolhido não existe mais$/,
    );
    expect(endText(pt, 'handoff', {})).not.toContain('setor');
    expect(endText(pt, 'unknown', { departmentName: 'Suporte' })).toBeNull();
    expect(
      eventText(pt, {
        event: 'bot_end',
        agentName: 'Triagem',
        reason: 'handoff',
        departmentName: 'Suporte',
      }),
    ).toContain('transferiu para o setor Suporte');
  });
});
