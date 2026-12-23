import type { chatPanel as en } from '../en/chat-panel';

export const chatPanel: Record<keyof typeof en, string> = {
  tabs: 'Sobre esta conversa',
  salesGoingOn: 'Vendas: {n} em andamento',
  back: 'Voltar para as vendas',
  history: 'Histórico',
  nothing: 'Nenhum negócio ou compra ainda.',
  couldntLoad: 'Não foi possível carregar as vendas.',
  sitePurchase: 'Compra pelo site',
  siteOrder: 'Compra pelo site, pedido {n}',
  attention: 'Precisa de atenção',
  openPage: 'Abrir a página do negócio',
  otherContact: 'Esta conversa não é mais do contato deste negócio. Abra a conversa de novo.',
};
