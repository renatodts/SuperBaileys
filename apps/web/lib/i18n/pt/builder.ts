import type { builder as en } from '../en/builder';

export const builder: Record<keyof typeof en, string> = {
  theBuilderStoppedBeforeFinishing: 'A IA parou antes de terminar.',
  chooseThisBotOnTheNumbers:
    ' Escolha este bot na página Dispositivos e ative-o quando estiver pronto.',
  tellMeHowTheBotShould:
    'Conte como o bot deve atender. Eu monto a proposta e você revisa antes de aplicar.',
  whatDoYouWantToChange: 'O que você quer mudar neste fluxo?',
  whatDoYouWantToChange2:
    'O que você quer mudar neste agente? Por exemplo: deixe o tom mais formal.',
  saveYourChangesBeforeUsingThe: 'Salve suas mudanças antes de usar a IA.',
  toUseTheBuilderAddAn:
    'Para usar a IA, libere para este workspace uma conexão de IA com um modelo.',
  toUseTheBuilderAskThe:
    'Para usar a IA, peça a quem administra a plataforma uma conexão de IA com um modelo.',
  theRequestIsTooBigTo: 'O pedido ficou grande demais para uma vez só. Tente dividir em partes.',
  theBuilderHasUsedItsShare:
    'A IA já usou a parte dela do limite mensal de tokens desta conexão; o resto fica para os bots atenderem. Escolha outro modelo ou peça a quem administra a plataforma para aumentar o limite.',
  theProviderTookTooLongTo:
    'O provedor demorou demais para responder. Tente dividir o pedido em partes.',
  theBuilderCouldntAnswer: 'A IA não conseguiu responder.',
  anItem: 'Um item',
  tooManyMessagesInARow: 'Muitas mensagens seguidas. Aguarde um minuto.',
  theBuilderIsAlreadyWorkingOn:
    'A IA já está trabalhando em outros pedidos deste workspace. Aguarde um deles terminar.',
  thisProposalHasAlreadyBeenApplied: 'Esta proposta já foi aplicada.',
  thisChangeCanNoLongerBe: 'Não dá mais para desfazer esta aplicação.',
  thisModelIsNoLongerAvailable:
    'Este modelo não está mais disponível. Escolha outro e envie de novo.',
  theWorkspaceHasReachedTheLimit:
    'O workspace chegou ao limite de bots (20) ou de agentes de IA (50).',
  theProposalHasAValueThat:
    'A proposta tem um valor que não pode ser salvo. Peça à IA para refazer.',
  undoTheLastChangeApplied: 'Desfazer a última aplicação?',
  new: 'novo',
  changed: 'mudou',
  removed: 'sai',
  noConnectionToTheServerTry: 'Sem conexão com o servidor. Tente de novo.',
  builder: 'Criar com IA',
  conversationWithTheBuilder: 'Conversa com a IA',
  messageToTheBuilder: 'Mensagem para a IA',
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
    '{item} mudou depois desta prévia. Peça à IA para refazer a proposta.',
  cantUndoJoinnamesHasChangedOr:
    'Não dá para desfazer: {joinNames} {names, plural, one {mudou ou está em uso} other {mudaram ou estão em uso}} desde a aplicação.',
  itemCantBeSavedLikeThis: '{item} não pode ser salvo assim. {stepId}{why}',
  stepStepid: 'Passo {stepId}: ',
  anItemNamedItemAlreadyExists:
    'Já existe um item com o nome {item}. Peça à IA para usar outro nome.',
  theseWillBeDeletedValue: 'Serão excluídos: {value}.',
  theseGoBackToWhatThey: 'Voltam ao que eram: {value}.',
  lastAppliedAtByItems: 'Última aplicação: {at}{by} ({items}).',
  byBy: ', por {by}',
  previewOfShown: 'Prévia de {shown}',
  useTheBuilder: 'Criar com IA',
  working: 'Trabalhando no seu pedido',
  writingAgents: 'Escrevendo {count} agentes de IA ao mesmo tempo',
  joining: 'Montando o fluxo',
  checking: 'Conferindo se faz o que você pediu',
  fixing: '{count, plural, one {Corrigindo # ponto} other {Corrigindo # pontos}}',
  rechecking: 'Conferindo de novo',
  checkedOk: 'Conferido: faz tudo o que você pediu.',
  checkedOpen: 'Conferido, mas há avisos na prévia.',
  checkedUnconfirmed: 'A última mudança não foi conferida. Veja os avisos na prévia.',
  checkedSkipped: 'Não deu para conferir esta proposta. Revise antes de aplicar.',
  seeWhatWasChecked: 'O que você pediu',
  requestDone: 'Feito:',
  requestLeft: '{text} (não ficou pronto)',
  requestMissing: '{text} (falta criar no painel)',
  openAiConnections: 'Abrir Conexões de IA',
  warnings: 'Avisos',
  warningsHintMissing:
    'O que falta na conta, crie no painel. O resto, corrija respondendo à IA na conversa. Você também pode aplicar assim.',
  warningsHint: 'Para corrigir, responda à IA na conversa. Você também pode aplicar assim.',
  discard: 'Descartar',
  nothingIsSavedUntilYouApply: 'Nada é salvo antes de você aplicar.',
  seeOnTheCanvas: 'Ver no canvas',
  instructions: 'Instruções',
  seeText: 'Ver texto',
  today: 'Hoje',
  new2: 'Novo',
  seeStep: 'Ver passo',
};
