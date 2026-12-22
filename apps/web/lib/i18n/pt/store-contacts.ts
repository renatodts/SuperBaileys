import type { storeContacts as en } from '../en/store-contacts';

export const storeContacts: Record<keyof typeof en, string> = {
  title: 'Contatos',
  none: 'Nenhum contato comprou desta loja ainda.',
  toldOne: 'A loja tem 1 contato.',
  toldMany: 'A loja tem {n} contatos.',
  waitingOne: '1 contato esperando para ser enviado.',
  waitingMany: '{n} contatos esperando para ser enviados.',
  offOne: '1 contato será enviado quando o envio for ligado.',
  offMany: '{n} contatos serão enviados quando o envio for ligado.',
  givenUpOne: '1 contato parado depois de 3 dias de falhas.',
  givenUpMany: '{n} contatos parados depois de 3 dias de falhas.',
  refusedOne: 'A loja não aceitou 1 contato. Corrija os dados para enviar de novo:',
  refusedMany: 'A loja não aceitou {n} contatos. Corrija os dados para enviar de novo:',
  refusedGone: 'A loja não aceitou o aviso de um contato excluído.',
  held: 'A loja não está recebendo contatos. {reason} Próxima tentativa em {time}.',
  address: 'Endereço para a loja ler as mudanças',
  addressHint:
    'Passe para quem cuida da loja, junto com a nossa chave de leitura. Por ele a loja lê as mudanças de contatos e vendas que perdeu.',
  readAt: 'Última leitura: {time}.',
  neverRead: 'A loja ainda não leu as mudanças.',
  noKey: 'Para a loja ler as mudanças, preencha e salve a nossa chave de leitura.',
  keyOff: 'A loja está desligada: as mudanças não podem ser lidas.',
};
