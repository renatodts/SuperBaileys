import type { shell as en } from '../en/shell';

export const shell: Record<keyof typeof en, string> = {
  onTheAgencysDomainOnceDns: 'No domínio da agência (depois que o DNS e o HTTPS estiverem ativos):',
  copyLink: 'Copiar link',
  copyDomainLink: 'Copiar link do domínio',
  when: 'Quando',
  platform: 'Plataforma',
  whatHappened: 'O que aconteceu',
  contacts: 'Contatos',
  sales: 'Vendas',
  team: 'Equipe',
  admin: 'Admin',
  openMenu: 'Abrir menu',
  main: 'Principal',
  myProfile: 'Meu perfil',
  menu: 'Menu',
  closeMenu: 'Fechar menu',
  keyboardShortcuts: 'Atalhos de teclado',
  namesAndNames2: '{names} e {names2}',
  helloUser: 'Olá, {user}',
  youDontHaveAccessToAny:
    'Você ainda não tem acesso a nenhuma empresa. Peça um convite ao responsável pela sua agência.',
  nothingRecordedYet: 'Nada registrado ainda.',
  theNumberNCompanyIsDisconnected: 'O número {n} ({company}) está desconectado.',
  seeNumbers: 'Ver números',
};
