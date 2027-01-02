import type { mode as en } from '../en/mode';

export const mode: Record<keyof typeof en, string> = {
  personal: 'Pessoal',
  personalLine: 'Suas conversas e seus contatos em um só lugar.',
  workspaces: 'Workspaces',
  workspacesLine: 'Um ou mais workspaces separados, cada um com as suas pessoas.',
  agencies: 'Várias organizações',
  operationMode: 'Modo de operação',
  howWillYouUse: 'Como você vai usar?',
  itCanBeYourName: 'Pode ser o seu nome.',
  activeWorkspaces: '{n, plural, one {Há # workspace ativo.} other {Há # workspaces ativos.}}',
  noActiveWorkspace: 'Não há workspace ativo.',
  needsOneWorkspace: 'Precisa de um só workspace ativo. Hoje são {n}.',
  needsAWorkspace: 'Precisa de um workspace ativo. Hoje não há nenhum.',
  cantUseNow: 'Ainda não dá para mudar para {mode}',
  personalTakes: 'Este modo funciona com só um workspace.',
  archiveTheOtherWorkspaces:
    'Arquive os workspaces que você não usa, até sobrar só um. As pessoas dos workspaces arquivados perdem o acesso, mas nada é apagado.',
  unarchiveAWorkspace: 'Desarquive o que você vai usar.',
  seeWorkspaces: 'Ver workspaces',
  changeMode: 'Mudar modo',
  modeSaved: 'Modo de operação salvo.',
  couldntLoadTheMode: 'Não foi possível carregar o modo de operação.',
  useTheDefaultBrand: 'Usar a marca padrão',
  useTheDefaultBrandAsk:
    'Usar a marca padrão? O nome, a cor e o logo deste workspace são removidos.',
  forEverybody: 'Para toda a plataforma',
  tooSmall: 'Este modo aceita só um workspace ativo. Escolha outro modo.',
  singleWorkspace: 'O modo de operação permite só um workspace ativo.',
  whoChangedTheMode: '{who} mudou o modo de operação de {from} para {to}',
  inUse: 'Em uso',
};
