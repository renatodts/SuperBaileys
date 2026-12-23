import type { ai as en } from '../en/ai';

export const ai: Record<keyof typeof en, string> = {
  simulated: ' (simulado)',
  conversationsSentToThisAgentAre:
    'As conversas enviadas a este agente serão processadas pelo provedor escolhido, com a chave e a conta da sua agência.',
  theProviderRefusedTheKey: 'A chave foi recusada pelo provedor.',
  modelNotFoundInThisConnection: 'Modelo não encontrado nesta conexão.',
  theProviderRefusedBecauseOfA: 'O provedor recusou por limite de uso ou de crédito.',
  theProvidersFreeQuotaIsUsed: 'A cota gratuita do provedor acabou por hoje.',
  theProviderDidntAnswerWithin60: 'O provedor não respondeu em 60 segundos.',
  couldntConnectToTheProvider: 'Não foi possível conectar ao provedor.',
  thisAddressPointsToAnInternal:
    'Este endereço não é permitido. Se for um endereço interno, adicione o nome dele à lista AI_PRIVATE_HOSTS do servidor.',
  thisConnectionsKeyCantBeRead: 'A chave desta conexão não pode ser lida. Informe a chave de novo.',
  thisProviderDoesntListModelsEnter:
    'Este provedor não lista modelos. Informe o modelo padrão e teste de novo.',
  theProviderAnsweredInAnUnexpected: 'O provedor respondeu num formato inesperado.',
  stillInUseInAnArchived:
    'Ainda em uso numa empresa arquivada. Desarquive a empresa, troque a conexão dela e tente de novo.',
  byTheAgent: 'pelo agente',
  byTheAgents: 'pelos agentes',
  thisConnectionIsStillInUse: 'Esta conexão ainda está em uso. Recarregue a página.',
  enterANameOf1To: 'Dê um nome de 1 a 60 caracteres.',
  useAValidHttpsAddress:
    'Use um endereço https:// válido. Se for um endereço interno, adicione o nome dele à lista AI_PRIVATE_HOSTS do servidor.',
  useHttpsApiCloudflareComClient:
    'Use https://api.cloudflare.com/client/v4/accounts/<ID da conta>/ai/v1 com o ID da sua conta Cloudflare.',
  theKeyHasSpacesOrIs: 'A chave tem espaços ou é longa demais.',
  theMonthlyLimitGoesFrom0: 'O limite mensal vai de 0 a 1.000.000.000 tokens.',
  theAudioLimitGoesFrom0: 'O limite de áudio vai de 0 a 100.000 minutos.',
  enterTheModelUpTo200: 'Informe o modelo (até 200 caracteres, sem espaços).',
  theInstructionsCanHaveUpTo: 'As instruções podem ter até 20.000 caracteres.',
  theTemperatureGoesFrom0To:
    'A temperatura vai de 0 a 2, com até duas casas decimais, ou fica vazia.',
  theMaximumNumberOfTokensGoes: 'O máximo de tokens vai de 1 a 8.000.',
  chooseOneOfTheAgencysConnections: 'Escolha uma conexão da agência.',
  oneOfTheToolsDoesntExist: 'Uma das ferramentas não existe. Recarregue a página.',
  aChosenFieldOrTagNo: 'Um campo ou etiqueta escolhido não existe mais. Recarregue a página.',
  chooseUpTo20SkillsThat: 'Escolha até 20 skills que existam.',
  chooseWhenEachMcpToolRuns:
    'Escolha quando cada ferramenta MCP executa: na hora ou depois do envio.',
  chooseUpTo30McpTools:
    'Escolha até 30 ferramentas MCP de servidores que existam. Recarregue a página e tente de novo.',
  aConnectionWithThisNameAlready: 'Já existe uma conexão com esse nome.',
  anAgentWithThisNameAlready: 'Já existe um agente com esse nome.',
  theModelDidntAnswerWithText: '(o modelo não respondeu com texto)',
  askTheAgencyMasterToAdd: 'Peça ao master da agência para adicionar uma conexão de IA.',
  limitOf20ConnectionsPerAgency: 'Limite de 20 conexões por agência.',
  limitOf50AiAgentsPer: 'Limite de 50 agentes de IA por empresa.',
  tooManyTestsInARow: 'Muitos testes seguidos. Aguarde um minuto.',
  tooManyModelRequestsWaitA: 'Muitas consultas de modelos. Aguarde um minuto.',
  waitForThePreviousTestTo: 'Aguarde o teste anterior terminar.',
  thisCompanyHasReachedTheMonthly:
    'Esta empresa atingiu o limite mensal de tokens desta conexão. Peça ao master da agência para aumentar.',
  theTestConversationIsOverThe:
    'A conversa de teste passou do limite (30 mensagens de até 4.000 caracteres).',
  notFound: 'Não encontrado.',
  aiAutofill: 'Preenchimento automático pela IA',
  whenOffNoAiAgentSaves:
    'Desligado, nenhum agente de IA salva campos nem mexe em etiquetas dos contatos desta empresa.',
  newAiAgent: 'Novo agente de IA',
  agent: 'Agente',
  theTokenLimitRanOutBefore:
    'O limite de tokens acabou antes da resposta. Aumente o máximo de tokens do agente.',
  customerMessage: 'Mensagem do cliente',
  writeAsTheCustomer: 'Escreva como o cliente',
  crmAndSales: 'CRM e vendas',
  tools: 'Ferramentas',
  turnOnWhatTheAgentCan: 'Ligue o que o agente pode fazer durante a conversa.',
  fieldsTheAiCanReadAnd: 'Campos que a IA pode ler e salvar',
  searchField: 'Buscar campo',
  tagsTheAiCanUse: 'Etiquetas que a IA pode usar',
  searchTag: 'Buscar etiqueta',
  skills: 'Skills',
  couldntListThisConnectionsModels: 'Não foi possível listar os modelos desta conexão.',
  noModel: 'sem modelo',
  eGGpt4oMini: 'Ex.: gpt-4o-mini',
  eGYouAreTheStores: 'Ex.: Você é o vendedor da loja. Responda em português, com frases curtas.',
  theProviderRefusedTheRequestStatus: 'O provedor recusou o pedido ({status}).{message}',
  namesAndRestMore: '{names} e mais {rest}',
  byAgentsAgent: 'por {agents} {agents, plural, one {agente} other {agentes}}',
  byTheAudioTranscriptionOfListed: 'pela transcrição de áudio de {listed}',
  byTheAudioTranscriptionOfTranscriptions:
    'pela transcrição de áudio de {transcriptions} {transcriptions, plural, one {empresa} other {empresas}}',
  inUsePartsChangeTheConnection: 'Em uso {parts}. Troque a conexão antes de excluir.',
  usedInFlowsFlowSRemove:
    'Usado em {flows, plural, one {# fluxo} other {# fluxos}}. Tire o agente das etapas antes de excluir.',
  prompttokensCompletiontokensTokensSecondsS:
    '{promptTokens} + {completionTokens} tokens · {seconds} s',
  turnOnTheSkillsTheAgent: 'Ligue as skills que o agente pode consultar, até {skillsmax}.',
  deleteTheAgentAgent: 'Excluir o agente {agent}?',
  couldntLoadTheAutofillSetting: 'Não foi possível carregar o preenchimento automático.',
  noAiConnectionsYetAddConnection: 'Nenhuma conexão de IA ainda. <a>Adicionar conexão</a>',
  couldntLoadTheAiAgents: 'Não foi possível carregar os agentes de IA.',
  noAiAgentsYet: 'Nenhum agente de IA ainda.',
  startOver: 'Recomeçar',
  talksToTheAgentAsIt:
    'Conversa com o agente como está na tela, sem salvar. Cada mensagem usa tokens da conexão.',
  thinking: 'Pensando…',
  couldntLoadTheTools: 'Não foi possível carregar as ferramentas.',
  loadingTools: 'Carregando ferramentas…',
  theCompanyHasNoTagsYet: 'A empresa ainda não tem etiquetas.',
  theAiDoesntReadDealValues:
    'A IA não lê o valor do negócio, não apaga dados e não marca negócios como ganhos ou perdidos.',
  noSkillsYetCreateOneIn: 'Nenhuma skill ainda. Crie na aba <a>Skills</a>.',
  global: 'global',
  couldntLoadTheAiAgent: 'Não foi possível carregar o agente de IA.',
  duplicate: 'Duplicar',
  instructions: 'Instruções',
  numberOf20000: '{number} de 20.000',
  temperature: 'Temperatura',
  optionalFrom0To2: 'Opcional, de 0 a 2.',
  maximumTokensInTheAnswer: 'Máximo de tokens da resposta',
  firstAndSecond: '{first} e {second}',
  firstApartFromSecond: '{first}; e {second}',
  markUpTo50ModelsThatAccept:
    'Marque até 50 modelos que aceitam imagens, cada um com até 200 caracteres e sem espaços.',
  readImages: 'Ler imagens',
  thePhotosCustomersSendGoTo:
    'As fotos que os clientes enviam vão para o provedor de IA desta conexão e gastam mais do limite mensal de tokens.',
  thisModelIsntMarkedMaster:
    'O modelo escolhido não está marcado como capaz de ler imagens, então o agente responde sem ver as fotos. <a>Marcar em Conexões de IA</a>',
  thisModelIsntMarkedAdmin:
    'O modelo escolhido não está marcado como capaz de ler imagens, então o agente responde sem ver as fotos. Quem marca os modelos é a agência, na conexão de IA.',
  dealData: 'Dados do negócio',
  searchDealData: 'Buscar',
  dealOwner: 'Responsável',
  dealCloseOn: 'Previsão de fechamento',
  whatAnAiAgentDoes:
    'Um agente de IA conversa com o cliente seguindo as suas instruções, dentro de um fluxo.',
  advanced: 'Avançado',
  showInDefaultTools: 'Mostrar em Ferramentas padrão',
};
