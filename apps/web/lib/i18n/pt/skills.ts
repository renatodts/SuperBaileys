import type { skills as en } from '../en/skills';

export const skills: Record<keyof typeof en, string> = {
  aSkillWithThisNameAlready: 'Já existe uma skill com esse nome.',
  limitOf100SkillsReached: 'Limite de 100 skills atingido.',
  fillInTheNameWhenTo: 'Preencha nome, "Quando usar" e conteúdo dentro dos limites.',
  skillNotFound: 'Skill não encontrada.',
  theSkillCouldntBeSaved: 'Não foi possível salvar a skill.',
  eGDeliveryPolicy: 'Ex.: Política de entrega',
  eGWhenTheCustomerAsks: 'Ex.: quando o cliente perguntar sobre prazo ou frete',
  couldntOpenTheSkill: 'Não foi possível abrir a skill.',
  theGlobalSkillCouldntBeChanged: 'Não foi possível mudar a skill global.',
  couldntDeleteTheSkill: 'Não foi possível excluir a skill.',
  editSkill: 'Editar skill',
  newSkill: 'Nova skill',
  companySkills: 'Skills do workspace',
  skill: 'Skill',
  agents: 'Agentes',
  globalSkills: 'Skills globais',
  showToTheAgency: 'Mostrar para a organização',
  deleteTheSkillNameItIs:
    'Excluir a skill {name}? Ela sai de {agents} {agents, plural, one {agente} other {agentes}}.',
  nCharacters: '{n} caracteres',
  replaceKCharacters: '{replace} mil caracteres',
  content: 'Conteúdo',
  acceptsMarkdown: 'Aceita Markdown.',
  couldntLoadTheSkills: 'Não foi possível carregar as skills.',
  noSkillsYet: 'Nenhuma skill ainda.',
  hiddenByTheAgency: '· Escondida pela organização',
  whatASkillIs:
    'Uma instrução longa que o agente de IA lê só quando precisa, como a política de trocas.',
};
