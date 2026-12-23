import type { storeMessages as en } from '../en/store-messages';

export const storeMessages: Record<keyof typeof en, string> = {
  title: 'Mensagens da loja',
  about:
    'A equipe da loja pode enviar uma mensagem de WhatsApp pelo painel dela. A mensagem sai pelo seu número e aparece na conversa, marcada como enviada pela loja.',
  number: 'Número do WhatsApp para conversas novas',
  numberHint:
    'Quem já tem conversa recebe pelo número dela. Se o número estiver desconectado, nada é enviado e a loja fica sabendo.',
  noNumber: 'Nenhum: só recebe quem já tem conversa',
  numberGone: 'Um número que não está mais aqui',
  testNumbers: 'Números do WhatsApp de teste',
  testNumbersHint:
    'Um em cada linha. Este é um painel de testes: só estes números recebem o que a loja pede.',
  invalidNumbers: 'Confira os números de teste: um telefone válido em cada linha, até 50.',
  invalidNumber: 'Este número não é mais do workspace. Escolha outro.',
  tell: 'Avisar a loja do que aconteceu com cada mensagem',
  tellHint:
    'Ligue só quando quem cuida da loja disser que ela já recebe este aviso. Só as mensagens pedidas depois disso são avisadas.',
  sentByStore: 'Enviada pela loja, por {name}',
  asked: 'Mensagem pedida pela loja',
  result: 'O que aconteceu com uma mensagem',
  conversation: 'Conversa {id}',
  storeSaysWhy: 'Quem pediu na loja viu o motivo.',
  invalid: 'Um campo do pedido estava errado.',
  noWhatsapp: 'O contato não tem número de WhatsApp.',
  notOnWhatsapp: 'O número não está no WhatsApp.',
  lookupLimit: 'O limite de números novos consultados no WhatsApp hoje acabou.',
  lookupFailed: 'O WhatsApp não disse se o número tem conta.',
  testNumberOnly: 'O número não está na lista de números de teste.',
  expired: 'Foi pedida mais de 10 minutos antes de chegar.',
  disconnected:
    'O número de WhatsApp estava desconectado, ou nenhum foi escolhido para conversas novas.',
  refusedResult: 'A loja não aceitou este aviso.',
  changed: '{who} mudou as mensagens da loja ({parts}){where}',
  partNumber: 'número para conversas novas',
  partTest: 'números de teste',
  partTellOn: 'a loja é avisada de cada mensagem',
  partTellOff: 'a loja não é mais avisada de cada mensagem',
};
