import type { departments as en } from '../en/departments';

export const departments: Record<keyof typeof en, string> = {
  notReceiving: 'Você não recebe conversas novas.',
  youAreAtTheLimitOf:
    'Você está no limite de conversas abertas. Resolva algumas para receber novas.',
  oneOfThePeopleNoLonger: 'Uma das pessoas não atende mais este workspace. Atualize a página.',
  aDepartmentWithThisNameAlready: 'Já existe uma fila com esse nome.',
  thisWorkspaceAlreadyHas50Departments:
    'Este workspace já tem 50 filas. Exclua alguma para criar outra.',
  thisDepartmentNoLongerExistsRefresh: 'Essa fila não existe mais. Atualize a página.',
  workspaceDepartments: 'Filas do workspace',
  automatic: 'Automática',
  manual: 'Manual',
  noPeople: 'Sem pessoas',
  noNumbers: 'Sem números do WhatsApp',
  newDepartment: 'Nova fila',
  addPerson: 'Adicionar pessoa',
  distributeAutomatically: 'Distribuir automaticamente',
  eachNewConversationGoesToOne:
    'Cada conversa nova vai para uma das pessoas da fila que estão com o painel em uso, em rodízio.',
  workspaceQuickReplies: 'Respostas rápidas do workspace',
  newQuickReply: 'Nova resposta rápida',
  eGHours: 'Ex.: horario',
  eGHelloNomeWeAre: 'Ex.: Olá, {{nome}}! Atendemos de segunda a sexta, das 8h às 18h.',
  useANameOfUpTo:
    'Use um nome de até {departmentnamemax} caracteres e um limite de 1 a {maxopenlimit} conversas.',
  editQ: 'Editar {q}',
  deleteTheDepartmentQItsConversations: 'Excluir a fila {q}? As conversas dela ficam sem fila.',
  deleteTheDepartmentUsedByFlows:
    'Excluir a fila {q}? As conversas dela ficam sem fila. Fluxos que enviam clientes para cá: {flows}. Esses clientes continuam esperando uma pessoa, fora desta fila.',
  editDepartment: 'Editar {department}',
  editShortcut: 'Editar /{shortcut}',
  deleteTheReplyShortcut: 'Excluir a resposta /{shortcut}?',
  couldntLoadTheDepartments: 'Não foi possível carregar as filas.',
  noDepartmentsYet: 'Nenhuma fila ainda.',
  distribution: 'Distribuição',
  limitOfOpenConversationsPerPerson: 'Limite de conversas abertas por pessoa',
  newReply: 'Nova resposta',
  couldntLoadTheQuickReplies: 'Não foi possível carregar as respostas rápidas.',
  noQuickRepliesYet: 'Nenhuma resposta rápida ainda.',
  shortcut: 'Atalho',
  typeBracesForAVariable: 'Digite {{ para usar o nome do contato ou de quem atende.',
  attendantsName: 'Nome de quem atende',
  botAnswersUntil: 'O bot {bot} atende o cliente até alguém assumir.',
  botAnswersOffHours:
    'O bot {bot} atende o cliente fora do horário de atendimento, até alguém assumir.',
  botAnswersAfter: 'O bot {bot} atende o cliente depois de {minutes} min, se ninguém assumir.',
  botHintNone: 'Opcional. Um bot que atende quem entra nesta fila até alguém assumir.',
  botHintPicked:
    'Atende quem entra na fila até alguém assumir. Quem já está esperando não recebe mensagem.',
  botHintInstead: 'Nesta fila, ele atende no lugar do bot de: {numbers}.',
  botHintOff: 'Este bot está desligado: até você ligar, o bot do número pode atender.',
  botNoLongerExists: 'Esse bot não existe mais. Escolha outro.',
  noBot: 'Sem bot',
};
