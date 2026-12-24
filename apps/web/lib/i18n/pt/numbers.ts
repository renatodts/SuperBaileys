import type { numbers as en } from '../en/numbers';

export const numbers: Record<keyof typeof en, string> = {
  couldntLoadTheHistoryProgress: 'Não foi possível carregar o progresso do histórico.',
  syncing: 'Sincronizando…',
  pausedNumberDisconnected: 'Pausada: número do WhatsApp desconectado',
  finished: 'Concluído',
  finishedWithFailures: 'Concluído com falhas',
  noHistorySyncedYet: 'Nenhum histórico sincronizado ainda',
  checkThatThePhoneIsOn:
    'Confira se o celular está ligado e com internet e peça de novo em Sincronizar histórico recente.',
  checkThatThePhoneIsOn2: 'Confira se o celular está ligado e com internet',
  noBot: 'Sem bot',
  changeBot: 'Trocar bot',
  chooseBot: 'Escolher bot',
  noDepartment: 'Sem setor',
  historyLoading: 'Histórico: carregando…',
  historySync: 'Sincronização do histórico',
  newNumber: 'Novo número do WhatsApp',
  couldntLoadTheBots: 'Não foi possível carregar os bots.',
  connectNumber: 'Conectar número do WhatsApp',
  connected: 'Conectado!',
  scanTheQrWithWhatsappOn: 'Escaneie o QR com o WhatsApp do celular',
  noConversationsToSync: 'Nenhuma conversa para sincronizar.',
  syncRecentHistory: 'Sincronizar histórico recente',
  waitingHourlyLimitReachedRequestsusedOf:
    'Em espera: limite por hora atingido ({requestsUsed} de {waitCap} pedidos)',
  requestsInTheLastHourRequestsused:
    'Pedidos ao celular na última hora: {requestsUsed} de {requestsPerHour}',
  historyHistorystateConversationsConversation:
    'Histórico: {historyState} · {conversations} {conversations, plural, one {conversa} other {conversas}}',
  nConversationInTheQueue:
    '{n} {n, plural, one {conversa} other {conversas}} aguardando sincronização',
  nConversationWithoutAnAnswerFrom:
    '{n} {n, plural, one {conversa} other {conversas}} sem resposta do celular nas últimas 24 h',
  resumesAtTime: 'Retoma às {time}',
  departmentN: 'Setor: {n}',
  detailsOf: 'Detalhes de {shown}',
  botOfTheNumberNumber: 'Bot do número: {number}',
  fInactive: '{f} (inativo)',
  queuedConversationInTheSyncQueue:
    '{queued} {queued, plural, one {conversa} other {conversas}} na fila de sincronização.',
  devices: 'Dispositivos',
  couldntLoadTheNumbers: 'Não foi possível carregar os números do WhatsApp.',
  connectAgain: 'Conectar de novo',
  connectTheFirst: 'Conecte um número do WhatsApp para começar a receber conversas.',
  connectANumber: 'Conectar um número do WhatsApp',
  noNumbersRegistered: 'Nenhum número do WhatsApp ainda.',
  connect: 'Conectar',
  stop: 'Desconectar',
  createDepartment: 'Criar setor',
  details: 'Ver detalhes',
  activeAt: 'Última atividade: {time}',
  neverActive: 'Sem atividade ainda',
  noPhoneYet: 'Ainda não conectado',
  addNumber: 'Adicionar número',
  numberNickname: 'Apelido do número',
  thisWorkspaceHasNoBotsYet: 'Este workspace ainda não tem bots.',
  createABot: 'Criar um bot',
  turnOffTheGreetingAndAway:
    'Desative a saudação e a mensagem de ausência do app WhatsApp Business neste número para o bot não ser interrompido.',
  unofficialConnection:
    'Esta conexão usa uma ferramenta de terceiros, sem vínculo com o WhatsApp. O WhatsApp tem políticas que restringem esse tipo de ferramenta e pode banir números que infringirem os <a>Termos de Uso</a> dele. Leia os termos antes de conectar.',
  whatsappLinkedDevicesLinkADevice: 'WhatsApp → Aparelhos conectados → Conectar um aparelho.',
  statusNumberstatus: 'Status: {numberStatus}…',
  syncRecentHistoryNumber: 'Sincronizar histórico recente: {number}',
  fetchesOlderMessagesOfRecentConversations:
    'Busca mensagens mais antigas das conversas recentes, uma conversa por vez. Pode levar algum tempo.',
  period: 'Período',
  last7Days: 'Últimos 7 dias',
  last30Days: 'Últimos 30 dias',
  last90Days: 'Últimos 90 dias',
  sync: 'Sincronizar',
  broughtSoFar:
    '{conversations, plural, one {# conversa} other {# conversas}} · {messages, plural, one {# mensagem trazida} other {# mensagens trazidas}}',
  inTheDepartmentAnswers: 'No setor {department}, quem atende é {bot}.',
};
