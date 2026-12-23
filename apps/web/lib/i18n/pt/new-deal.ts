import type { newDeal as en } from '../en/new-deal';

export const newDeal: Record<keyof typeof en, string> = {
  save: 'Salvar no funil',
  moreWays: 'Outras formas de salvar',
  close: 'Marcar como ganho',
  closeWithLink: 'Marcar como ganho e gerar link',
  terms: 'Desconto, frete ou dinheiro recebido',
  typeValue: 'Digitar só o valor',
  noProducts: 'Sem produtos enquanto a loja não responde. {reason}',
  picksWait:
    'Os produtos que você escolheu não são salvos agora. Eles voltam quando a loja responder.',
  couldntLoad: 'Não foi possível carregar a loja e os campos do workspace.',
  checking: 'Lendo a loja…',
  noDate: 'sem previsão',
  noValue: 'Sem valor',
  invalidTerms: 'Confira os valores',
  discard: 'O que você preencheu ainda não foi salvo.',
  done: 'Negócio ganho',
  existed: 'Este negócio já tinha sido criado. Ele está salvo como aparece aqui.',
  notClosed: 'Salvo no funil, ainda não está como ganho.',
  deal: 'Negócio',
  open: 'Abrir o negócio',
  couldntOpen: 'O negócio está salvo, mas não foi possível carregá-lo aqui.',
  showOnCreate: 'Mostrar ao criar',
  showOnCreateHint: 'O campo aparece no formulário de um novo negócio.',
  filled: 'campos preenchidos: {fields}',
  details: 'Mais detalhes',
};
