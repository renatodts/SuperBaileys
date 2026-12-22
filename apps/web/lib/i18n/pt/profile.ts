import type { profile as en } from '../en/profile';

export const profile: Record<keyof typeof en, string> = {
  signatureSaved: 'Assinatura salva.',
  passwordChangedYourOtherSessionsWere: 'Senha alterada. Suas outras sessões foram encerradas.',
  signMyMessages: 'Assinar minhas mensagens',
  theCustomerSeesWhoIsAnswering: 'O cliente vê quem está atendendo.',
  howTheCustomerReadsIt: 'Como o cliente lê',
  displayName: 'Nome de exibição',
  howToSign: 'Como assinar',
  helloHowCanIHelp: 'Olá! Como posso ajudar?',
  currentPassword: 'Senha atual',
  newPassword: 'Nova senha',
  atLeast12Characters: 'Pelo menos 12 caracteres.',
  changePassword: 'Alterar senha',
  language: 'Idioma',
  automatic: 'Automático',
  english: 'English',
  portuguese: 'Português',
  automaticFollowsYourBrowser: 'O automático segue o idioma do seu navegador.',
};
