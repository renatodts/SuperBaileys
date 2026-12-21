// PDF text extraction (36-knowledge-base criterion 16, door 3): runs alone in a child process
// started by `pdf-text.ts` under `ulimit -d` and a heap cap, so a hostile PDF can only kill this
// process. Reads the PDF from stdin, writes `{"pages": [...]}` to stdout, exits 2 on any failure.
// Plain JavaScript on purpose: it is copied to `dist/` as is and run by `node`.
import { extractText, getDocumentProxy } from 'unpdf';

const MAX_PAGES = Number(process.env.KB_PDF_MAX_PAGES ?? 500);

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks);
}

try {
  const bytes = await readStdin();
  const pdf = await getDocumentProxy(new Uint8Array(bytes), { isEvalSupported: false });
  const total = Math.min(pdf.numPages, MAX_PAGES);
  const pages = [];
  if (total === pdf.numPages) {
    const { text } = await extractText(pdf, { mergePages: false });
    pages.push(...text);
  } else {
    for (let i = 1; i <= total; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      pages.push(content.items.map((it) => ('str' in it ? it.str : '')).join(' '));
    }
  }
  process.stdout.write(JSON.stringify({ pages, total: pdf.numPages }));
  process.exit(0);
} catch {
  process.exit(2);
}
