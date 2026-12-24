import type { mcp as en } from '../en/mcp';

export const mcp: Record<keyof typeof en, string> = {
  theServerReceives:
    'O servidor MCP recebe o que o agente enviar, inclusive dados que o cliente informou.',
  nToolsInUse: '{n, plural, one {# ferramenta em uso} other {# ferramentas em uso}}',
  toolsNotDiscoveredYet: 'Ferramentas ainda não descobertas.',
  toolsFromThePreviousVersionDiscover: 'Ferramentas da versão anterior; descubra de novo.',
  couldntDiscoverTheTools: 'Não foi possível descobrir as ferramentas.',
  theServerRefusedAccessCheckThe:
    'O servidor MCP recusou o acesso. Confira os cabeçalhos (por exemplo a chave).',
  theServerDidntAnswerWithin15: 'O servidor MCP não respondeu em 15 segundos.',
  couldntConnectToTheServer: 'Não foi possível conectar ao servidor MCP.',
  theServerTriedToRedirectTo:
    'O servidor MCP tentou redirecionar para outro endereço, o que não é permitido.',
  theServerDoesntSpeakAVersion: 'O servidor não fala uma versão do MCP que o SuperBaileys aceite.',
  theServerAnsweredInAFormat: 'O servidor respondeu num formato que não é MCP.',
  theServersResponseWasOver1: 'A resposta do servidor MCP passou de 1 MB.',
  theServerAnsweredWithAnError: 'O servidor MCP respondeu com um erro.',
  thisAddressPointsToAnInternal: 'Este endereço aponta para uma rede interna e não é permitido.',
  theServerAddressIsntValid: 'O endereço do servidor MCP não é válido.',
  theHeadersCantBeReadEnter: 'Os cabeçalhos não podem ser lidos. Informe os valores de novo.',
  checkTheFieldsANameOf:
    'Confira os campos: nome de 1 a 60 caracteres, até 5 cabeçalhos com nome válido e valor de até 2.000 caracteres.',
  useAValidHttpsAddressUp:
    'Use um endereço https:// válido (até 500 caracteres, sem usuário e senha).',
  limitOf20McpServersReached: 'Limite de 20 servidores MCP atingido.',
  anMcpServerWithThisName: 'Já existe um servidor MCP com esse nome.',
  tooManyDiscoveriesInARow: 'Muitas descobertas seguidas. Aguarde um minuto.',
  oneOfTheItemsNoLonger: 'Um dos itens não existe mais. Recarregue a página.',
  chooseUpTo30McpTools:
    'Escolha até 30 ferramentas externas de servidores MCP que existam. Recarregue a página e tente de novo.',
  serverNotFound: 'Servidor MCP não encontrado.',
  eGStoreStock: 'Ex.: Estoque da loja',
  httpsMcpExampleComMcp: 'https://mcp.exemplo.com.br/mcp',
  savingAndDiscovering: 'Salvando e descobrindo…',
  editServer: 'Editar servidor MCP',
  globalMcpServers: 'Servidores MCP globais',
  mcpServers: 'Servidores MCP',
  checkedAt: 'verificado em {at}',
  hideTools: 'Ocultar ferramentas',
  discovering: 'Descobrindo…',
  discoverTools: 'Descobrir ferramentas',
  mcpTools: 'Ferramentas externas',
  fromThePlatform:
    'Estes vêm da plataforma. Desligue um para que nenhum agente deste workspace possa usá-lo.',
  theServerAnsweredHttp: 'O servidor MCP respondeu {http}.',
  deleteNameAgentsAgentSUse:
    'Excluir "{name}"? {agents, plural, one {# agente usa este servidor MCP e perde} other {# agentes usam este servidor MCP e perdem}} as ferramentas dele.',
  deleteName: 'Excluir "{name}"?',
  headerNameI: 'Nome do cabeçalho {i}',
  headerValueI: 'Valor do cabeçalho {i}',
  storedHint: 'guardado (••••{hint})',
  removeHeaderI: 'Remover cabeçalho {i}',
  toolsOfServer: 'Ferramentas de {server}',
  toolsToolS: '{tools, plural, one {# ferramenta} other {# ferramentas}}',
  theAddressChangedToAnotherSite:
    'O endereço de “{name}” mudou de site: informe de novo o valor de {dropped}.',
  dailyperworkspaceCallsADayPerWorkspace: ' · {dailyPerWorkspace} chamadas por workspace por dia',
  toolsTools: 'Ferramentas ({tools})',
  serverAddress: 'Endereço do servidor MCP',
  remoteMcpServersStreamableHttp: 'Servidores MCP remotos (Streamable HTTP).',
  headers: 'Cabeçalhos',
  addHeader: 'Adicionar cabeçalho',
  valuesAreStoredEncryptedAndAre:
    'Os valores ficam guardados com segurança e não aparecem de novo.',
  callsADayPerWorkspace: 'Chamadas por workspace por dia',
  from0To1000000: 'De 0 a 100.000; 0 bloqueia o servidor MCP.',
  noTools: 'Nenhuma ferramenta.',
  readOnly: 'Somente leitura',
  agentsAgentS: '{agents, plural, one {# agente} other {# agentes}}',
  toolsOfTheMcpServersRegistered:
    'Ligue as ferramentas de servidores MCP que o agente pode usar, até {mcptoolsperagent}.',
  withSimulateAnAttendantOnAn:
    'Com Simular atendente ligado, uma ação “Depois do envio” só acontece se a resposta do bot for enviada; “Na hora” acontece mesmo se a resposta for reavaliada.',
  couldntLoadTheMcpServers: 'Não foi possível carregar os servidores MCP.',
  noMcpServersRegisterOneIn: 'Nenhum servidor MCP ainda. <a>Adicionar servidor MCP</a>',
  noToolsDiscovered: 'Nenhuma ferramenta descoberta.',
  run: 'Executar',
  rightAway: 'Na hora',
  afterSending: 'Depois do envio',
  unavailable: 'Indisponíveis',
  newServer: 'Novo servidor MCP',
  noServersYet: 'Este workspace ainda não tem servidores MCP próprios',
  whatAServerDoes:
    'Um servidor MCP dá ao agente de IA ferramentas de outros sistemas, como estoque ou agenda.',
  leaveBlankToKeep: 'Deixe vazio para manter o valor atual.',
};
