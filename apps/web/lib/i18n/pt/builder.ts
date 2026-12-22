import type { builder as en } from '../en/builder';

export const builder: Record<keyof typeof en, string> = {
  theBuilderStoppedBeforeFinishing: 'O builder parou antes de terminar.',
  chooseThisBotOnTheNumbers: ' Escolha este bot na página Números e ative-o quando estiver pronto.',
  changesApplied: 'Mudanças aplicadas.',
  tellMeHowTheBotShould:
    'Conte como o bot deve atender. Eu monto a proposta e você revisa antes de aplicar.',
  whatDoYouWantToChange: 'O que você quer mudar neste fluxo?',
  whatDoYouWantToChange2:
    'O que você quer mudar neste agente? Por exemplo: deixe o tom mais formal.',
  saveYourChangesBeforeUsingThe: 'Salve suas mudanças antes de usar o builder.',
  toUseTheBuilderAddAn: 'Para usar o builder, adicione uma conexão de IA com um modelo.',
  toUseTheBuilderAskThe:
    'Para usar o builder, peça ao master da agência para adicionar uma conexão de IA com um modelo.',
  theRequestIsTooBigTo: 'O pedido ficou grande demais para uma vez só. Tente dividir em partes.',
  theBuilderHasUsedItsShare:
    'O builder já usou a parte dele do limite mensal de tokens desta conexão; o resto fica para os bots atenderem. Escolha outro modelo ou peça ao master da agência para aumentar o limite.',
  theProviderTookTooLongTo:
    'O provedor demorou demais para responder. Tente dividir o pedido em partes.',
  theBuilderCouldntAnswer: 'O builder não conseguiu responder.',
  anItem: 'Um item',
  tooManyMessagesInARow: 'Muitas mensagens seguidas. Aguarde um minuto.',
  theBuilderIsAlreadyWorkingOn:
    'O builder já está trabalhando em outros pedidos desta empresa. Aguarde um deles terminar.',
  thisProposalHasAlreadyBeenApplied: 'Esta proposta já foi aplicada.',
  thisChangeCanNoLongerBe: 'Não dá mais para desfazer esta aplicação.',
  thisModelIsNoLongerAvailable:
    'Este modelo não está mais disponível. Escolha outro e envie de novo.',
  theCompanyHasReachedTheLimit: 'A empresa chegou ao limite de bots (20) ou de agentes de IA (50).',
  theProposalHasAValueThat:
    'A proposta tem um valor que não pode ser salvo. Peça ao builder para refazer.',
  undoTheLastChangeApplied: 'Desfazer a última aplicação?',
  new: 'novo',
  changed: 'mudou',
  removed: 'sai',
  noConnectionToTheServerTry: 'Sem conexão com o servidor. Tente de novo.',
  builder: 'Builder',
  conversationWithTheBuilder: 'Conversa com o builder',
  messageToTheBuilder: 'Mensagem para o builder',
  undo: 'Desfazer',
  newConversation: 'Nova conversa',
  startAnotherConversationTheCurrentProposal:
    'Começar outra conversa? A proposta atual será descartada.',
  startAnother: 'Começar outra',
  previewOfTheChanges: 'Prévia das mudanças',
  aiAgent: 'Agente de IA',
  willBeCreated: 'será criado',
  willChange: 'vai mudar',
  noInstructions: 'Sem instruções',
  noText: 'Sem texto',
  trigger: 'Gatilho',
  changesAppliedHint: 'Mudanças aplicadas.{hint}',
  theseNoLongerExistAndWere: ' Não existem mais e ficaram de fora: {dropped}.',
  changesUndoneGone: 'Aplicação desfeita.{gone}',
  itemChangedAfterThisPreviewAsk:
    '{item} mudou depois desta prévia. Peça ao builder para refazer a proposta.',
  cantUndoJoinnamesHasChangedOr:
    'Não dá para desfazer: {joinNames} {names, plural, one {mudou ou está em uso} other {mudaram ou estão em uso}} desde a aplicação.',
  itemCantBeSavedLikeThis: '{item} não pode ser salvo assim. {stepId}{why}',
  stepStepid: 'Passo {stepId}: ',
  anItemNamedItemAlreadyExists:
    'Já existe um item com o nome {item}. Peça ao builder para usar outro nome.',
  theseWillBeDeletedValue: 'Serão excluídos: {value}.',
  theseGoBackToWhatThey: 'Voltam ao que eram: {value}.',
  lastAppliedAtByItems: 'Última aplicação: {at}{by} ({items}).',
  byBy: ', por {by}',
  previewOfShown: 'Prévia de {shown}',
  useTheBuilder: 'Usar o builder',
  thinking: 'Pensando…',
  openAiConnections: 'Abrir Conexões de IA',
  attention: 'Atenção:',
  discard: 'Descartar',
  nothingIsSavedUntilYouApply: 'Nada é salvo antes de você aplicar.',
  seeOnTheCanvas: 'Ver no canvas',
  instructions: 'Instruções',
  seeText: 'Ver texto',
  today: 'Hoje',
  new2: 'Novo',
  seeStep: 'Ver passo',
};
