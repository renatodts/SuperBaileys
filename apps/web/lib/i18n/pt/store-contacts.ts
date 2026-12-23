import type { storeContacts as en } from '../en/store-contacts';

export const storeContacts: Record<keyof typeof en, string> = {
  title: 'Contatos',
  none: 'Nenhum contato comprou desta loja ainda.',
  toldOne: 'A loja tem 1 contato.',
  toldMany: 'A loja tem {n} contatos.',
  waitingOne: '1 contato esperando para ser enviado.',
  waitingMany: '{n} contatos esperando para ser enviados.',
  offOne: '1 contato será enviado quando o envio à loja começar.',
  offMany: '{n} contatos serão enviados quando o envio à loja começar.',
  givenUpOne: '1 contato parado depois de 3 dias de falhas.',
  givenUpMany: '{n} contatos parados depois de 3 dias de falhas.',
  refusedOne: 'A loja não aceitou 1 contato. Corrija os dados para enviar de novo:',
  refusedMany: 'A loja não aceitou {n} contatos. Corrija os dados para enviar de novo:',
  refusedGone: 'A loja não aceitou o aviso de um contato excluído.',
  held: 'A loja não está recebendo contatos. {reason} Próxima tentativa em {time}.',
  address: 'URL da API desta plataforma',
  addressHint: 'Informe na loja, junto com a chave de API desta plataforma.',
  readAt: 'Última consulta da loja: {time}.',
  neverRead: 'A loja ainda não consultou as mudanças.',
  noKey:
    'Para a loja consultar contatos e vendas, preencha e salve, em Conexão, a chave de API desta plataforma.',
  keyOff: 'A loja está desligada: as mudanças não podem ser consultadas.',
};
