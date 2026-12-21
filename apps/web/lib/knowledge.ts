// Knowledge base (36-knowledge-base): the shapes of `/kb/documents` and the screen's texts.

export const KB_TITLE_MAX = 120;
export const KB_CONTENT_MAX = 200_000;
export const KB_PDF_MAX_BYTES = 10 * 1024 * 1024;

export type KbSource = 'text' | 'pdf' | 'page';

export interface KbDocumentItem {
  id: string;
  title: string;
  source: KbSource;
  fileName: string | null;
  url: string | null;
  chars: number;
  chunks: number;
  truncated: boolean;
  updatedAt: string;
  updatedBy: string | null;
}

export interface KbDocumentDetail extends KbDocumentItem {
  content: string;
}

export interface KbList {
  documents: KbDocumentItem[];
  usage: { documents: number; chars: number; maxDocuments: number; maxChars: number };
}

export const SOURCE_LABEL: Record<KbSource, string> = {
  text: 'Texto',
  pdf: 'PDF',
  page: 'Página',
};

/** Criterion 1 (product-owner condition 3): shown on the page and in every add form. */
export const QUOTE_WARNING =
  'Os agentes podem citar qualquer trecho destes documentos para clientes, inclusive em grupos. Não adicione informações internas (custos, margens, senhas).';

export const EMPTY_TEXT =
  'Nenhum documento. Adicione textos, PDFs ou páginas para os agentes consultarem com a ferramenta Buscar na base.';

export const PDF_REPLACE = 'Para trocar o PDF, exclua este documento e envie o arquivo novo.';

const ERRORS: Record<string, string> = {
  invalid_document: 'Preencha o título (até 120 caracteres) e o conteúdo (até 200.000 caracteres).',
  invalid_request: 'Preencha o título (até 120 caracteres) e o conteúdo (até 200.000 caracteres).',
  title_taken: 'Já existe um documento com esse título.',
  kb_limit: 'Limite da base atingido: 200 documentos ou 2.000.000 de caracteres por empresa.',
  not_editable: 'Só documentos de texto podem ter o conteúdo editado.',
  not_page: 'Só páginas podem ser atualizadas.',
  not_pdf: 'Envie um arquivo PDF.',
  pdf_unreadable:
    'Não foi possível ler o PDF (arquivo inválido, protegido por senha ou grande demais).',
  pdf_no_text: 'O PDF não tem texto selecionável (talvez seja digitalizado).',
  kb_busy: 'Outro PDF está sendo lido agora. Tente de novo em alguns segundos.',
  invalid_url: 'Endereço inválido ou bloqueado. Use uma página pública com http:// ou https://.',
  page_not_html: 'O endereço não é uma página (é um arquivo, imagem ou PDF).',
  page_no_text: 'A página não tem texto para guardar.',
  page_unreadable: 'Não foi possível ler a página (fora do ar, lenta ou bloqueada).',
  forbidden: 'Você não tem permissão para isso.',
  not_found: 'Documento não encontrado.',
};

/** The Portuguese text of an api error code (criterion 21); 413 = body too large. */
export function kbErrorText(code: string | undefined, status?: number): string {
  if (code && ERRORS[code]) return ERRORS[code];
  if (status === 413) return 'Arquivo ou texto grande demais (PDF até 10 MB).';
  return 'Não foi possível salvar o documento.';
}

export const charsText = (n: number) =>
  n === 1 ? '1 caractere' : `${n.toLocaleString('pt-BR')} caracteres`;

/** "12 de 200 documentos · 48.000 de 2.000.000 caracteres" (criterion 1). */
export function usageText(u: KbList['usage']): string {
  return `${u.documents} de ${u.maxDocuments} documentos · ${u.chars.toLocaleString('pt-BR')} de ${u.maxChars.toLocaleString('pt-BR')} caracteres`;
}
