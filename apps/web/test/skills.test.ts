import { describe, expect, it } from 'vitest';
import { deleteQuestion, sizeText, skillErrorText } from '../lib/skills';
import { pt } from './tr';

// 18-ai-tools criteria 21, 22: the texts of Bots › Skills.
describe('skill texts', () => {
  it('asks how many agents lose the skill (22)', () => {
    expect(deleteQuestion(pt, 'Entrega', 3)).toBe('Excluir a skill Entrega? Ela sai de 3 agentes.');
    expect(deleteQuestion(pt, 'Entrega', 1)).toBe('Excluir a skill Entrega? Ela sai de 1 agente.');
    expect(deleteQuestion(pt, 'Entrega', 0)).toBe('Excluir a skill Entrega? Ela sai de 0 agentes.');
  });

  it('names a taken name and sizes (21)', () => {
    expect(skillErrorText(pt, 'name_taken')).toBe('Já existe uma skill com esse nome.');
    expect(sizeText(pt, 340)).toBe('340 caracteres');
    expect(sizeText(pt, 12_500)).toBe('12,5 mil caracteres');
  });
});
