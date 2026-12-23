import type { privacy as en } from '../en/privacy';

/** Erasing a person (88-privacy). */
export const privacy: Record<keyof typeof en, string> = {
  eraseData: 'Apagar dados',
  eraseTitle: 'Apagar dados de {name}',
  willBeErased: 'Isto será apagado:',
  theContact: 'O contato e seus campos',
  conversations: '{n, plural, one {# conversa} other {# conversas}}',
  messages: '{n, plural, one {# mensagem} other {# mensagens}}',
  groupMessages: '{n, plural, one {# mensagem em grupos} other {# mensagens em grupos}}',
  files: '{n, plural, one {# arquivo} other {# arquivos}}',
  deals: '{n, plural, one {# negócio} other {# negócios}}',
  dealsWon:
    '{n, plural, one {# negócio} other {# negócios}}, {won} {won, plural, one {ganho} other {ganhos}}',
  salesOpen:
    '{n, plural, one {# venda aguarda pagamento e será cancelada na loja.} other {# vendas aguardam pagamento e serão canceladas na loja.}}',
  ordersStay:
    '{n, plural, one {# pedido da loja continua, sem os dados de quem comprou.} other {# pedidos da loja continuam, sem os dados de quem comprou.}}',
  keepCopy: 'Se a lei exige guardar algo, salve antes.',
  cantBeUndone: 'Isso não pode ser desfeito.',
  typeWord: 'Digite {word} para confirmar',
  word: 'APAGAR',
  erasing: 'Apagando...',
  counting: 'Vendo o que está guardado...',
  erasedBuyer: 'Dados de quem comprou apagados',
  orderErased:
    'Os dados de quem comprou este pedido foram apagados, por isso ele fica sem contato.',
  whoErased: '{who} apagou os dados de um contato',
  erasedContactCreate: '{who} criou um contato que teve os dados apagados',
  erasedContactUpdate: '{who} alterou um contato que teve os dados apagados',
  erasedContactDelete: '{who} excluiu um contato',
  erasedContactMerge: '{who} mesclou dois contatos que tiveram os dados apagados',
  erasedTagAdd: '{who} colocou uma etiqueta em um contato que teve os dados apagados',
  erasedTagRemove: '{who} tirou uma etiqueta de um contato que teve os dados apagados',
  erasedAiAutofill: '{who} mudou o preenchimento por IA de um contato que teve os dados apagados',
  erasedBot: '{who} mudou o bot de um contato que teve os dados apagados',
  erasedOrderLink: '{who} ligou um pedido da loja a um contato que teve os dados apagados',
  erasedConversationStart: '{who} iniciou uma conversa com um contato que teve os dados apagados',
  erasedDealCreate: '{who} criou um negócio de um contato que teve os dados apagados',
  erasedDealMove: '{who} moveu um negócio de um contato que teve os dados apagados',
  erasedDealStatus:
    '{who} mudou o resultado de um negócio de um contato que teve os dados apagados',
  erasedDealUpdate: '{who} alterou um negócio de um contato que teve os dados apagados',
  erasedDealDelete: '{who} excluiu um negócio de um contato que teve os dados apagados',
  erasedDealStore: '{who} mudou a venda na loja de um contato que teve os dados apagados',
  erasedOther: '{who} fez algo com um contato que teve os dados apagados',
  erasedAnother: 'um contato que teve os dados apagados',
};
