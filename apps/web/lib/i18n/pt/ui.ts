import type { ui as en } from '../en/ui';

export const ui: Record<keyof typeof en, string> = {
  remove: 'Remover {label}',
  reorder: 'Reordenar {name}',
  picked: 'Movendo {name}. Use as setas para mover e Espaço ou Enter para soltar. Esc cancela.',
  dropped: '{name} solta na posição {at} de {count}.',
  position: 'Posição {at} de {count}.',
  moveCanceled: 'Movimento cancelado.',
  listChanged: 'A lista mudou. Movimento cancelado.',
  messages: 'Avisos',
  closeMessage: 'Fechar aviso',
  toLatest: 'Ir para a última mensagem',
  newMessages: 'Mensagens novas',
  tourCount: '{at} de {count}',
  tourBack: 'Voltar',
  tourNext: 'Avançar',
  tourSkip: 'Pular',
  tourDone: 'Concluir',
};
