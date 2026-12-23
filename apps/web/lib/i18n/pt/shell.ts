import type { shell as en } from '../en/shell';

export const shell: Record<keyof typeof en, string> = {
  onTheCustomDomainOnceDns: 'No domínio próprio (depois que o DNS e o HTTPS estiverem ativos):',
  copyLink: 'Copiar link',
  copyDomainLink: 'Copiar link do domínio',
  when: 'Quando',
  platform: 'Plataforma',
  whatHappened: 'O que aconteceu',
  contacts: 'Contatos',
  sales: 'Vendas',
  openMenu: 'Abrir menu',
  main: 'Principal',
  menu: 'Menu',
  closeMenu: 'Fechar menu',
  keyboardShortcuts: 'Atalhos de teclado',
  namesAndNames2: '{names} e {names2}',
  helloUser: 'Olá, {user}',
  youDontHaveAccessToAny:
    'Você ainda não tem acesso a nenhum espaço. Peça um convite ao responsável pela sua organização.',
  nothingRecordedYet: 'Nada registrado ainda.',
  theNumberNIsDisconnected: 'O número do WhatsApp {n} está desconectado.',
  theNumberNCompanyIsDisconnected: 'O número do WhatsApp {n} ({company}) está desconectado.',
  seeNumbers: 'Ver números',
};
