import type { skills as en } from '../en/skills';

export const skills: Record<keyof typeof en, string> = {
  aSkillWithThisNameAlready: 'Já existe uma skill com esse nome.',
  limitOf100SkillsReached: 'Limite de 100 skills atingido.',
  fillInTheNameWhenTo: 'Preencha nome, "Quando usar" e conteúdo dentro dos limites.',
  skillNotFound: 'Skill não encontrada.',
  theSkillCouldntBeSaved: 'Não foi possível salvar a skill.',
  eGDeliveryPolicy: 'Ex.: Política de entrega',
  eGWhenTheCustomerAsks: 'Ex.: perguntas sobre frete',
  couldntOpenTheSkill: 'Não foi possível abrir a skill.',
  theGlobalSkillCouldntBeChanged: 'Não foi possível mudar a skill global.',
  couldntDeleteTheSkill: 'Não foi possível excluir a skill.',
  editSkill: 'Editar skill',
  newSkill: 'Nova skill',
  workspaceSkills: 'Skills do workspace',
  skill: 'Skill',
  agents: 'Agentes',
  globalSkills: 'Skills globais',
  fromThePlatform:
    'Estas vêm da plataforma. Desligue uma para que nenhum agente deste workspace possa usá-la.',
  deleteTheSkillNameItIs:
    'Excluir a skill {name}? Ela sai de {agents} {agents, plural, one {agente} other {agentes}}.',
  nCharacters: '{n} caracteres',
  replaceKCharacters: '{replace} mil caracteres',
  content: 'Conteúdo',
  acceptsMarkdown: 'Aceita Markdown.',
  couldntLoadTheSkills: 'Não foi possível carregar as skills.',
  noSkillsYet: 'Este workspace ainda não tem skills próprias.',
  whatASkillIs:
    'Uma instrução longa que o agente de IA lê só quando precisa, como a política de trocas.',
};
