// Skills of AI agents (18-ai-tools S3): the shapes of `/ai-skills` and `/admin/ai/skills`.

export const SKILL_NAME_MAX = 60;
export const SKILL_WHEN_MAX = 300;
export const SKILL_CONTENT_MAX = 20_000;

export interface SkillItem {
  id: string;
  name: string;
  when: string;
  size: number;
  agents: number;
}

export interface SkillDetail extends SkillItem {
  content: string;
  updatedAt: string;
}

export interface SkillLists {
  skills: SkillItem[];
  /** `hidden` only for masters (35-mcp-servers criterion 25). */
  global: (Omit<SkillItem, 'agents'> & { hidden?: boolean })[];
  canHide: boolean;
}

export interface SkillDraft {
  name: string;
  when: string;
  content: string;
}

const ERRORS: Record<string, string> = {
  name_taken: 'Já existe uma skill com esse nome.',
  limit_reached: 'Limite de 100 skills atingido.',
  invalid_skill: 'Preencha nome, "Quando usar" e conteúdo dentro dos limites.',
  forbidden: 'Você não tem permissão para isso.',
  not_found: 'Skill não encontrada.',
};

export const skillErrorText = (code?: string) =>
  (code && ERRORS[code]) || 'Não foi possível salvar a skill.';

/** "Ela sai de N agentes." (criteria 22, 25). */
export function deleteQuestion(name: string, agents: number) {
  const n = agents === 1 ? '1 agente' : `${agents} agentes`;
  return `Excluir a skill ${name}? Ela sai de ${n}.`;
}

export const sizeText = (n: number) =>
  n < 1000 ? `${n} caracteres` : `${(n / 1000).toFixed(1).replace('.', ',')} mil caracteres`;
