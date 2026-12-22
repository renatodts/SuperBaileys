import type { domains as en } from '../en/domains';

export const domains: Record<keyof typeof en, string> = {
  pending: 'Pendente',
  verified: 'Verificado',
  certificateActive: 'Certificado ativo',
  error: 'Erro',
  weCouldntLookUpTheDns:
    'Não conseguimos consultar o DNS agora. Vamos tentar de novo em instantes.',
  thisDomainIsAlreadyInUse:
    'Este domínio já está em uso por uma agência ou empresa. Remova-o de lá primeiro ou fale com o administrador da instância.',
  weHaventFoundTheTxtRecord: 'Ainda não encontramos o registro TXT.',
  theTxtRecordExistsButWith: 'O registro TXT existe, mas com outro valor. Copie o valor de novo.',
  theDomainDoesntPointAnywhereYet:
    'O domínio ainda não aponta para nenhum lugar. Crie o registro CNAME ou o A.',
  thereIsAnAaaaRecordPointing:
    'Há um registro AAAA apontando para outro lugar. Apague o AAAA deste nome.',
  theCloudflareProxyIsOnFor:
    'O proxy do Cloudflare está ligado neste nome. Deixe o registro como "Somente DNS" (nuvem cinza).',
  theAddressAnswersButStillWithout:
    'O endereço responde, mas ainda sem um certificado válido. Se continuar assim, fale com o administrador da instância.',
  theAddressDidntAnswerOverHttps:
    'O endereço não respondeu por HTTPS. Se continuar assim, fale com o administrador da instância.',
  theAddressOpensAnotherSiteNot:
    'O endereço abre outro site, não o seu painel. Confira para onde ele aponta.',
  somethingWentWrongWithThisDomain:
    'Algo deu errado com este domínio. Verifique de novo em alguns minutos.',
  dnsCanTakeAFewHours:
    'O DNS pode levar algumas horas para atualizar. Você pode fechar esta página, mas volte aqui depois para concluir.',
  theDnsIsRightWeAre:
    'O DNS está certo. Estamos ativando o HTTPS, o que costuma levar alguns minutos. Mantenha esta página aberta.',
  couldntLoadTheDomainRefreshThe: 'Não foi possível carregar o domínio. Atualize a página.',
  customDomain: 'Domínio próprio',
  thePanelAtYourOwnAddress: 'O painel no seu próprio endereço, com a sua marca.',
  changeDomain: 'Trocar domínio',
  registerDomain: 'Cadastrar domínio',
  removeDomain: 'Remover domínio',
  noDomainRegistered: 'Nenhum domínio cadastrado.',
  noDomainAskTheInstanceAdministrator:
    'Nenhum domínio. Peça ao administrador da instância para configurar.',
  cancelRegistration: 'Cancelar cadastro',
  yesCancel: 'Sim, cancelar',
  checking: 'Verificando…',
  checkNow: 'Verificar agora',
  found: 'Encontrado',
  continue: 'Continuar',
  panelYourcompanyCom: 'painel.suaempresa.com.br',
  theDomainPointsToAnotherAddress:
    'O domínio aponta para outro endereço{found}. Troque pelo valor indicado e apague os registros antigos deste nome.',
  removeDomainItStopsOpeningYour:
    'Remover {domain}? Ele deixa de abrir o seu painel. As pessoas passam a entrar pelo endereço principal.',
  cancelTheRegistrationOfDomainTo:
    'Cancelar o cadastro de {domain}? Para usar esse domínio depois, será preciso criar um novo registro TXT.',
  copyTheTolowercaseOfTheOf: 'Copiar {toLowerCase} do registro {of}',
  toChangeOrRemoveItAsk: 'Para trocar ou remover, peça ao administrador da instância.',
  createTheseRecordsWhereYourDomains:
    'Crie estes registros onde o DNS do seu domínio é gerenciado:',
  thisIsYourDomainsMainAddress:
    'Este é o endereço principal do seu domínio. Se você já tem um site nele, o site para de abrir quando o registro A mudar. Prefira um subdomínio, como painel.suaempresa.com.br.',
  yourProviderDoesntAcceptCnameUse:
    'Seu provedor não aceita CNAME? Use o registro {type} no lugar dele',
  someProvidersCompleteTheNameWith:
    'Alguns provedores completam o nome com o seu domínio. Nesse caso, digite só a parte que vem antes dele.',
  state: 'Situação',
  domain: 'Domínio',
  useASubdomainLikePanelYourcompany:
    'Use um subdomínio, como painel.suaempresa.com.br. O seu site continua onde está.',
  thisLooksLikeYourSitesAddress:
    'Este parece ser o endereço do seu site. Se continuar, o site que está nele deixa de abrir quando você mudar o DNS.',
  currentKeepsWorkingUntilTheNew:
    '{current} continua funcionando até o novo endereço ficar pronto. Depois disso, ele deixa de abrir o seu painel e as pessoas precisam usar o novo endereço.',
  companyDomainsUnavailable: 'O domínio próprio ainda não está disponível nesta instalação.',
  whoSignsInOnACompanyDomain:
    'Neste endereço entram só as pessoas desta empresa e os masters da agência, e todos veem só esta empresa. Os masters cuidam da agência pelo endereço principal.',
};
