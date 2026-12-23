import type { version as en } from '../en/version';

export const version: Record<keyof typeof en, string> = {
  available: 'Versão {version} disponível',
  youHave: 'Você usa a {version}.',
  readBefore: 'Leia antes de atualizar:',
  seeWhatChanged: 'Ver o que mudou',
  howToUpdate: 'Como atualizar',
  upToDate: 'Atualizado',
  latest: 'Última versão publicada: {version}',
  updateAvailable: 'Atualização disponível',
};
