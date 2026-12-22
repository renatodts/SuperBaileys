import type { queues as en } from '../en/queues';

export const queues: Record<keyof typeof en, string> = {
  youAreAtTheLimitOf:
    'Você está no limite de conversas abertas. Resolva algumas para receber novas.',
  oneOfThePeopleNoLonger: 'Uma das pessoas não atende mais esta empresa. Atualize a página.',
  aQueueWithThisNameAlready: 'Já existe uma fila com esse nome.',
  thisCompanyAlreadyHas50Queues: 'Esta empresa já tem 50 filas. Exclua alguma para criar outra.',
  thisQueueNoLongerExistsRefresh: 'Essa fila não existe mais. Atualize a página.',
  companyQueues: 'Filas da empresa',
  automatic: 'Automática',
  manual: 'Manual',
  noPeople: 'Sem pessoas',
  noNumbers: 'Sem números',
  newQueue: 'Nova fila',
  addPerson: 'Adicionar pessoa',
  distributeAutomatically: 'Distribuir automaticamente',
  eachNewConversationGoesToOne:
    'Cada conversa nova vai para uma das pessoas da fila que estão com o painel em uso, em rodízio.',
  companyQuickReplies: 'Respostas rápidas da empresa',
  newQuickReply: 'Nova resposta rápida',
  eGHours: 'Ex.: horario',
  eGHelloNomeWeAre: 'Ex.: Olá, {{nome}}! Atendemos de segunda a sexta, das 8h às 18h.',
  useANameOfUpTo:
    'Use um nome de até {queuenamemax} caracteres e um limite de 1 a {maxopenlimit} conversas.',
  editQ: 'Editar {q}',
  deleteTheQueueQItsConversations: 'Excluir a fila {q}? As conversas dela ficam sem fila.',
  deleteTheQueueUsedByFlows:
    'Excluir a fila {q}? As conversas dela ficam sem fila. Fluxos que enviam clientes para cá: {flows}. Esses clientes continuam esperando uma pessoa, fora desta fila.',
  editQueue: 'Editar {queue}',
  editShortcut: 'Editar /{shortcut}',
  deleteTheReplyShortcut: 'Excluir a resposta /{shortcut}?',
  separateConversationsByDepartmentChooseThe:
    'Separe as conversas por setor. Escolha a fila de cada número em',
  couldntLoadTheQueues: 'Não foi possível carregar as filas.',
  loadingQueues: 'Carregando filas…',
  noQueuesYet: 'Nenhuma fila ainda.',
  distribution: 'Distribuição',
  limitOfOpenConversationsPerPerson: 'Limite de conversas abertas por pessoa',
  readyMadeTextsForTheTeam:
    'Textos prontos para a equipe usar nas conversas, digitando / na caixa de mensagem.',
  newReply: 'Nova resposta',
  couldntLoadTheQuickReplies: 'Não foi possível carregar as respostas rápidas.',
  loadingQuickReplies: 'Carregando respostas rápidas…',
  noQuickRepliesYet: 'Nenhuma resposta rápida ainda.',
  shortcut: 'Atalho',
  useNomeForTheCustomersName:
    'Use {{nome}} para o nome do cliente e {{atendente}} para o de quem atende.',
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
