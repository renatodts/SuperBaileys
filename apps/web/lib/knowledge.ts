// Knowledge base (36-knowledge-base): the shapes of `/kb/documents` and the screen's texts.

import { numberText } from './dates';
import type { Translate } from './i18n';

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

export const sourceLabels = (tr: Translate): Record<KbSource, string> => ({
  text: tr('common.text'),
  pdf: 'PDF',
  page: tr('knowledge.page'),
});

/** Criterion 1 (product-owner condition 3): shown on the page and in every add form. */
export const quoteWarning = (tr: Translate) => tr('knowledge.agentsCanQuoteAnyPartOf');

export const emptyText = (tr: Translate) => tr('knowledge.noDocumentsAddTextsPdfsOr');

export const pdfReplace = (tr: Translate) => tr('knowledge.toReplaceThePdfDeleteThis');

const errorTexts = (tr: Translate): Record<string, string> => ({
  invalid_document: tr('knowledge.fillInTheTitleUpTo'),
  invalid_request: tr('knowledge.fillInTheTitleUpTo'),
  title_taken: tr('knowledge.aDocumentWithThisTitleAlready'),
  kb_limit: tr('knowledge.knowledgeBaseLimitReached200Documents'),
  not_editable: tr('knowledge.onlyTextDocumentsCanHaveTheir'),
  not_page: tr('knowledge.onlyPagesCanBeRefreshed'),
  not_pdf: tr('knowledge.uploadAPdfFile'),
  pdf_unreadable: tr('knowledge.thePdfCouldntBeReadInvalid'),
  pdf_no_text: tr('knowledge.thePdfHasNoSelectableText'),
  kb_busy: tr('knowledge.anotherPdfIsBeingReadRight'),
  invalid_url: tr('knowledge.invalidOrBlockedAddressUseA'),
  page_not_html: tr('knowledge.theAddressIsntAPageIt'),
  page_no_text: tr('knowledge.thePageHasNoTextTo'),
  page_unreadable: tr('knowledge.thePageCouldntBeReadOffline'),
  forbidden: tr('common.youDontHavePermissionToDo'),
  not_found: tr('knowledge.documentNotFound'),
});

/** The text of an api error code (criterion 21); 413 = body too large. */
export function kbErrorText(tr: Translate, code: string | undefined, status?: number): string {
  const known = code && errorTexts(tr)[code];
  if (known) return known;
  if (status === 413) return tr('knowledge.fileOrTextTooBigPdf');
  return tr('knowledge.theDocumentCouldntBeSaved');
}

export const charsText = (tr: Translate, n: number) =>
  `${numberText(tr, n)} ${n === 1 ? 'caractere' : 'caracteres'}`;

/** "12 de 200 documentos · 48.000 de 2.000.000 caracteres" (criterion 1). */
export function usageText(tr: Translate, u: KbList['usage']): string {
  return tr('knowledge.documentsOfMaxdocumentsDocumentsNumberOf', {
    documents: u.documents,
    maxDocuments: u.maxDocuments,
    number: numberText(tr, u.chars),
    number2: numberText(tr, u.maxChars),
  });
}
