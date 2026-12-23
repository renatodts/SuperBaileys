import type { storeSales as en } from '../en/store-sales';

export const storeSales: Record<keyof typeof en, string> = {
  askedBy: 'Pedida pela loja, por {name}',
  lostBy: 'A loja desistiu da venda, por {name}',
  linkSentBy: 'Link enviado pela loja, por {who}, em {time}.',
  asked: 'Venda pedida pela loja',
  lossAsked: 'Desistência de venda pedida pela loja',
  createdWon: '{actorName} criou o negócio em {stage}{pipeline}, já com a venda fechada',
  gaveUp: '{actorName} desistiu da venda na loja; o negócio continuou aberto aqui',
  saleNotFound: 'A venda não é deste workspace.',
  saleNotWon: 'O negócio tinha sido reaberto ou perdido.',
  saleChanged: 'A venda mudou aqui depois que a tela da loja foi aberta.',
  alreadyPaid: 'O pedido da venda já estava pago.',
  unknownVariant: 'Um dos produtos não está mais na loja.',
  soldOut: 'Não havia unidades suficientes de um dos produtos.',
  notForSale: 'Um dos produtos não estava à venda.',
  discountTooHigh: 'O desconto era maior do que a loja permite.',
  ambiguousContact: 'Mais de um contato tem este email, e não veio um telefone.',
  storeUnavailable: 'A loja não respondeu quando os produtos foram lidos.',
  storeOff: 'Os negócios ganhos não estão sendo enviados à loja.',
};
