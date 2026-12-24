import type { groups as en } from '../en/groups';

export const groups: Record<keyof typeof en, string> = {
  nParticipants: '{n, plural, one {# participante} other {# participantes}}',
  thisNumberIsNoLongerIn: 'Este número não está mais no grupo',
  onlyAdminsCanSendMessagesIn: 'Só administradores podem enviar mensagens neste grupo',
  everyone: 'Todos',
  noBotInThisGroup: 'Nenhum bot neste grupo',
  onlyTheseParticipants: 'Só estes participantes',
  everyoneExceptThese: 'Todos menos estes',
  botInTheGroup: 'Bot no grupo',
  keywords: 'Palavras-chave',
  priceHours: 'preço, horário',
  groupParticipants: 'Participantes do grupo',
  answersInThisGroupAgentname: 'Responde neste grupo: {agentName}',
  aOff: '{a} (desligado)',
  none: 'Nenhum',
  answersWhenSomeoneMentionsTheNumber:
    'Responde quando mencionarem o número no grupo ou escreverem uma palavra-chave, citando a mensagem de quem chamou. Em grupos, o fluxo não lê nem salva dados do CRM.',
  whoCanCallTheBot: 'Quem pode chamar o bot',
  couldntLoadTheGroup: 'Não foi possível carregar o grupo.',
  participants: 'Participantes',
  noKnownParticipantsYet: 'Nenhum participante conhecido ainda.',
};
