verified_sha: 2395a196b3f106a2c508112bf989c4d705641d6a
fix_pass_sha: ad7b925dc72acca9967e1ab05681e51d325900ad

# Review: 36-knowledge-base (5a1ab1b..2395a19, nothing uncommitted)

**Verdict: changes needed.** Almost everything works as the plan says: the request, Q1-Q8 and the Must never rows. One confirmed defect breaks criterion 2 and the Q4 sources reply. Any document whose text has a character outside the BMP is refused with a 500. That covers an emoji in pasted text and astral symbols in a PDF.

How this was checked:

- I read the request, every quoted Answer (Q1-Q8 and the Must never answer), the criteria and the Must never rows against the code: `packages/db/src/knowledge.ts`, migrations 0035/0036, `apps/api/src/kb-routes.ts`, `pdf-text.ts`/`.mjs`, the `toolSetup`/executor/worker/Test wiring, `readPage`, and the web screen, tabs, error map and audit sentences.
- I ran the feature's e2e (`E2E_SKIP_BUILD=1 pnpm e2e -g "an admin adds a text"`). It passed at desktop and phone. It used images that were already built, so I can't tell whether they match HEAD.
- I ran one throwaway Playwright spec on the e2e stack, which has its own compose project and throwaway data. It took screenshots at 1280x800 and 390x844 (empty list, list, PDF view, rename form, emoji save) and hit the API. Then I deleted it.
- The scratch copies of both probes and the screenshots are in `/tmp/kbprobe/`.
- The backlog `ideia` "Semantic search in the knowledge base" (`kb-semantica`) exists in the dashboard. Its notes give the pgvector/production-image reason and the missing embeddings model, as Q1 asks. I only read it.

## Captures

The plan says there are no design captures for this feature (`## Differences from the source`: "no binding capture"), so there are no inventory tables. I checked the screen against the criteria instead:

- tab after Skills;
- the warning on the page and in each form;
- the usage line;
- "To replace the PDF, delete this document and upload the new file." on a PDF view, with only "Rename", no "Refresh" and no content edit;
- no sideways scroll at either size (scrollWidth - clientWidth = 0).

## Findings

1. **A document with an emoji or any other astral character can't be stored: the API answers 500 and the screen says "The document couldn't be saved."** (criteria 2, 16, 19; Q4 "pasted text up to 200,000 characters").
   - Cause: `createDocument`/`updateDocument`/`refreshDocument` store `chars: content.length`, which counts UTF-16 code units. The migration 0036 CHECK `kb_documents_sizes` requires `"chars" = char_length("content")`, which counts code points. Any surrogate pair makes the two differ.
   - Customer-facing text from WhatsApp businesses often has emojis, so this is a common case, not an edge case. It affects pasted text, PDFs (e.g. math-bold digits) and pages.
   - Probe 1 (db, throwaway `packages/db/test/zz-kb-probe.test.ts`, copy at `/tmp/kbprobe/zz-kb-probe.test.ts`):
     - `createDocument(source 'text', title 'Horário', content 'Abrimos às 9h 😀 e fechamos às 18h.')` → `new row for relation "kb_documents" violates check constraint "kb_documents_sizes"` (params show `chars` = 35 for 34 code points).
     - Source `pdf` content `'Preço 𝟏𝟎 reais'` → the same violation.
     - The same text without the emoji → stored.
   - Probe 2 (e2e stack, throwaway `e2e/tests/zz-probe-kb.spec.ts`, copy in `/tmp/kbprobe/`):
     - `POST /api/kb/documents {title:'Emoji desktop', content:'Abrimos às 9h 😀'}` → `500 {"error":"internal"}` (desktop and phone).
     - Through the UI, "Christmas 🎄 sale" → the error line "The document couldn't be saved." (`/tmp/kbprobe/emoji-desktop.png`).

No `differs` rows: there are no captures.

## Notes

- `singular` maps the folded stopword `"mais"` to `"mal"` (`-ais`→`-al`), and likewise `"pais"`→`"pal"` and `"seis"`→`"sel"`. During probe 1, the query `"qual o mais barato?"` (which is the cheapest?) returned a passage whose only match was `"mal"`. This makes ranking worse but loses no data.
- `freeTitle`: a derived title of 115 characters gets " (100)" or more past 99 copies, which makes 121 characters. `cleanTitle` doesn't run on the result, so the CHECK would throw a 500. This is theoretical (it needs 100 same-named imports). Not probed.
- Page import checks `url` at ≤2000 characters before `new URL(...).toString()`, which can percent-encode it longer. The `url` CHECK would then 500. Edge case, not probed.
- Criterion 2 says the title is "one line": `cleanTitle` joins a multi-line title into one line instead of refusing it.
- `cleanExtracted` cuts at 200,000 UTF-16 units with `slice` and can split a surrogate pair. It is moot until finding 1 is fixed.
- On desktop, the actions `<td>` has `className="row-actions"` (flex on a table cell). The cell draws offset from the row, with a light band above "Abrir/Excluir" in the list (`/tmp/kbprobe/list-desktop.png`). This is cosmetic.
- The PDF route's request log line (Fastify's default) carries the query string, including `fileName` and an optional `title`. That is the document's name, not its text, so it is outside the Must never row's "text". Noted only.
- The PDF route reads up to 10 MB into memory before checking access. `authed` runs first, so only signed-in users can do this.
- The feature e2e ran with `E2E_SKIP_BUILD=1` against prebuilt images, so it doesn't prove those images match HEAD.
- Everything else checked held:
  - access: 404/403 and the master path;
  - RLS and composite FKs;
  - limits under the company lock, including editing at the limit;
  - edit/refresh/delete inside one transaction, with refresh reading the page before writing;
  - blank `consulta` → `erro: argumentos inválidos` through the executor's required-argument check;
  - the tool is dropped when the company has no documents, and the spec lists up to 20 titles;
  - the worker search runs under the conversation's tenant, and Test (agent and flow) runs the real search;
  - `bot_tools` stores labels only;
  - no AI connection is read when storing or searching;
  - the page agent refuses private addresses;
  - the PDF child runs under `ulimit -d` with a timeout, one at a time per process (`kb_busy`), with 415/413/422 mapped;
  - the Admin › AI list includes the tool;
  - audit sentences and the error map.
