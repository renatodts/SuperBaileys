import type { knowledge as en } from '../en/knowledge';

export const knowledge: Record<keyof typeof en, string> = {
  page: 'Página',
  agentsCanQuoteAnyPartOf:
    'Os agentes podem citar qualquer trecho destes documentos para clientes, inclusive em grupos. Não adicione informações internas (custos, margens, senhas).',
  noDocumentsAddTextsPdfsOr:
    'Nenhum documento. Adicione textos, PDFs ou páginas para os agentes consultarem com a ferramenta Buscar na base.',
  toReplaceThePdfDeleteThis: 'Para trocar o PDF, exclua este documento e envie o arquivo novo.',
  fillInTheTitleUpTo:
    'Preencha o título (até 120 caracteres) e o conteúdo (até 200.000 caracteres).',
  aDocumentWithThisTitleAlready: 'Já existe um documento com esse título.',
  knowledgeBaseLimitReached200Documents:
    'Limite da base atingido: 200 documentos ou 2.000.000 de caracteres por empresa.',
  onlyTextDocumentsCanHaveTheir: 'Só documentos de texto podem ter o conteúdo editado.',
  onlyPagesCanBeRefreshed: 'Só páginas podem ser atualizadas.',
  uploadAPdfFile: 'Envie um arquivo PDF.',
  thePdfCouldntBeReadInvalid:
    'Não foi possível ler o PDF (arquivo inválido, protegido por senha ou grande demais).',
  thePdfHasNoSelectableText: 'O PDF não tem texto selecionável (talvez seja digitalizado).',
  anotherPdfIsBeingReadRight: 'Outro PDF está sendo lido agora. Tente de novo em alguns segundos.',
  invalidOrBlockedAddressUseA:
    'Endereço inválido ou bloqueado. Use uma página pública com http:// ou https://.',
  theAddressIsntAPageIt: 'O endereço não é uma página (é um arquivo, imagem ou PDF).',
  thePageHasNoTextTo: 'A página não tem texto para guardar.',
  thePageCouldntBeReadOffline: 'Não foi possível ler a página (fora do ar, lenta ou bloqueada).',
  documentNotFound: 'Documento não encontrado.',
  fileOrTextTooBigPdf: 'Arquivo ou texto grande demais (PDF até 10 MB).',
  theDocumentCouldntBeSaved: 'Não foi possível salvar o documento.',
  readingThePdf: 'Lendo o PDF…',
  pdfAdded: 'PDF adicionado.',
  readingThePage: 'Lendo a página…',
  pageRefreshed: 'Página atualizada.',
  documentDeleted: 'Documento excluído.',
  pageAdded: 'Página adicionada.',
  cutAt200000Characters: ' · cortado em 200.000 caracteres',
  rename: 'Renomear',
  knowledgeBaseDocuments: 'Documentos da base de conhecimento',
  source: 'Origem',
  updated: 'Atualizado',
  editText: 'Editar texto',
  renameDocument: 'Renomear documento',
  newText: 'Novo texto',
  eGExchangePolicy: 'Ex.: Política de trocas',
  importPage: 'Importar página',
  httpsWwwYourstoreComExchanges: 'https://www.sualoja.com.br/trocas',
  usesThePageTitle: 'Usa o título da página',
  import: 'Importar',
  documentsOfMaxdocumentsDocumentsNumberOf:
    '{documents} de {maxDocuments} documentos · {number} de {number2} caracteres',
  deleteTheDocumentDAgentsStop: 'Excluir o documento {d}? Os agentes deixam de consultá-lo.',
  documentsThatAiAgentsLookUp:
    'Documentos que os agentes de IA consultam com a ferramenta Buscar na base: políticas, preços, catálogo, perguntas frequentes. Ligue a ferramenta na página de cada agente.',
  refresh: 'Atualizar',
  addText: 'Adicionar texto',
  uploadPdf: 'Enviar PDF',
  couldntLoadTheKnowledgeBase: 'Não foi possível carregar a base de conhecimento.',
  cutAt200000Characters2: '· cortado em 200.000 caracteres',
  open: 'Abrir',
  content: 'Conteúdo',
  address: 'Endereço',
};
