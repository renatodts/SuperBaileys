import { ERR_PAGE_BLOCKED, ERR_PAGE_TYPE, readPage, type WebOptions } from '@superbaileys/ai';
import {
  CONTROL_CHARS,
  cleanExtracted,
  createDocument,
  deleteDocument,
  derivedTitle,
  getDocument,
  InboxError,
  listDocuments,
  pageToRefresh,
  refreshDocument,
  type Tx,
  updateDocument,
} from '@superbaileys/db';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorOf } from './ai-routes.js';
import { PDF_MAX_BYTES, type PdfOptions, pdfText } from './pdf-text.js';
import type { Auth } from './session.js';

// Knowledge base (36-knowledge-base): Bots › Knowledge base. Reading a PDF or a page happens
// outside any transaction (seconds), then the text is stored in one transaction with its chunks.

export interface KbRouteContext {
  authed: <T>(
    fn: (req: FastifyRequest, reply: FastifyReply, auth: Auth) => Promise<T>,
  ) => (req: FastifyRequest, reply: FastifyReply) => Promise<T | FastifyReply>;
  scoped: <T>(auth: Auth, fn: (tx: Tx) => Promise<T>) => Promise<T>;
  idParam: (req: FastifyRequest) => string;
  /** The page reader's options: the guard keeps an empty private list (criterion 19). */
  web: WebOptions;
  log: FastifyBaseLogger;
  pdf?: PdfOptions;
}

/** JSON bodies of up to 200,000 characters (criterion 2), above the app's 64 KB default. */
export const KB_JSON_MAX_BYTES = 1024 * 1024;
/** What a page read may return before the 200,000 cut (its HTML is capped at 1 MB). */
const PAGE_TEXT_READ = 1024 * 1024;
/** A PDF with less text than this is a scan (criterion 17). */
export const PDF_MIN_TEXT = 20;

const parse = <T extends z.ZodTypeAny>(schema: T, v: unknown): z.infer<T> => {
  const r = schema.safeParse(v);
  if (!r.success) throw new InboxError(400, 'invalid_request');
  return r.data;
};

const CONTROL_ALL = new RegExp(CONTROL_CHARS.source, 'g');

const workspaceQuery = z.object({ workspaceId: z.string().uuid() });
const textBody = z
  .object({ workspaceId: z.string().uuid(), title: z.string().max(1000), content: z.string() })
  .strict();
const pageBody = z
  .object({
    workspaceId: z.string().uuid(),
    url: z.string().max(2000),
    title: z.string().max(1000).optional(),
  })
  .strict();
const patchBody = z
  .object({ title: z.string().max(1000).optional(), content: z.string().optional() })
  .strict();
const pdfQuery = z.object({
  workspaceId: z.string().uuid(),
  fileName: z.string().min(1).max(255),
  title: z.string().max(1000).optional(),
});

/** A page as stored text, or the refusal of criterion 19. */
async function readPageText(raw: string, web: WebOptions) {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new InboxError(400, 'invalid_url');
  }
  // the normalized form can grow past the stored column's 2,000 (review notes)
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.toString().length > 2000) {
    throw new InboxError(400, 'invalid_url');
  }
  const r = await readPage(url.toString(), web, PAGE_TEXT_READ);
  if (!r.ok) {
    if (r.error === ERR_PAGE_BLOCKED || r.error === 'erro: endereço inválido') {
      throw new InboxError(400, 'invalid_url');
    }
    if (r.error === ERR_PAGE_TYPE) throw new InboxError(422, 'page_not_html');
    throw new InboxError(422, 'page_unreadable');
  }
  const text = cleanExtracted(r.text);
  if (text.content.length === 0) throw new InboxError(422, 'page_no_text');
  return { ...text, title: r.title, url: url.toString(), host: url.hostname };
}

export function registerKbRoutes(app: FastifyInstance, c: KbRouteContext): void {
  const { authed, scoped, idParam } = c;

  app.get(
    '/kb/documents',
    authed(async (req, _reply, auth) => {
      const { workspaceId } = parse(workspaceQuery, req.query);
      return scoped(auth, (tx) => listDocuments(tx, actorOf(auth), workspaceId));
    }),
  );

  app.get(
    '/kb/documents/:id',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => getDocument(tx, actorOf(auth), idParam(req))),
    ),
  );

  app.delete(
    '/kb/documents/:id',
    authed(async (req, reply, auth) => {
      await scoped(auth, (tx) => deleteDocument(tx, actorOf(auth), idParam(req)));
      return reply.code(204).send();
    }),
  );

  app.post(
    '/kb/documents/:id/refresh',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const a = actorOf(auth);
      const url = await scoped(auth, (tx) => pageToRefresh(tx, a, id));
      // criterion 20: a failed read throws here, before anything is written
      const read = await readPageText(url, c.web);
      return scoped(auth, (tx) => refreshDocument(tx, a, id, read));
    }),
  );

  app.post(
    '/kb/documents/page',
    authed(async (req, reply, auth) => {
      const body = parse(pageBody, req.body);
      const a = actorOf(auth);
      // the access check runs before the page is fetched
      await scoped(auth, (tx) => listDocuments(tx, a, body.workspaceId));
      const read = await readPageText(body.url, c.web);
      const created = await scoped(auth, (tx) =>
        createDocument(tx, a, {
          workspaceId: body.workspaceId,
          source: 'page',
          ...(body.title !== undefined ? { title: body.title } : {}),
          fallbackTitle: derivedTitle(read.title, read.host),
          content: read.content,
          truncated: read.truncated,
          url: read.url,
        }),
      );
      return reply.code(201).send(created);
    }),
  );

  // Text documents (criterion 2): a 200,000-character content needs more than the 64 KB default.
  app.register(async (scope) => {
    scope.post(
      '/kb/documents',
      { bodyLimit: KB_JSON_MAX_BYTES },
      authed(async (req, reply, auth) => {
        const body = parse(textBody, req.body);
        const created = await scoped(auth, (tx) =>
          createDocument(tx, actorOf(auth), {
            workspaceId: body.workspaceId,
            source: 'text',
            title: body.title,
            content: body.content,
          }),
        );
        return reply.code(201).send(created);
      }),
    );
    scope.patch(
      '/kb/documents/:id',
      { bodyLimit: KB_JSON_MAX_BYTES },
      authed(async (req, _reply, auth) => {
        const id = idParam(req);
        const body = parse(patchBody, req.body);
        const patch = {
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.content !== undefined ? { content: body.content } : {}),
        };
        return scoped(auth, (tx) => updateDocument(tx, actorOf(auth), id, patch));
      }),
    );
  });

  // The body is the PDF itself (criterion 16), read into memory and never stored.
  app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(
      '*',
      { parseAs: 'buffer', bodyLimit: PDF_MAX_BYTES },
      (_req, body, done) => done(null, body),
    );
    scope.post(
      '/kb/documents/pdf',
      { bodyLimit: PDF_MAX_BYTES },
      authed(async (req, reply, auth) => {
        const type = String(req.headers['content-type'] ?? '').toLowerCase();
        if (!type.startsWith('application/pdf')) throw new InboxError(415, 'not_pdf');
        const q = parse(pdfQuery, req.query);
        const a = actorOf(auth);
        const file = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        // the access check runs before the file is read
        await scoped(auth, (tx) => listDocuments(tx, a, q.workspaceId));
        const started = Date.now();
        let text: { content: string; truncated: boolean };
        try {
          const pdf = await pdfText(file, c.pdf);
          text = cleanExtracted(pdf.pages.map((p) => p.trim()).join('\n\n'));
          if (text.content.replace(/\s/g, '').length < PDF_MIN_TEXT) {
            throw new InboxError(422, 'pdf_no_text');
          }
        } catch (err) {
          // ids and codes only (AD-006)
          const code = err instanceof InboxError ? err.code : 'pdf_failed';
          c.log.warn(
            { workspaceId: q.workspaceId, code, bytes: file.length, ms: Date.now() - started },
            'kb pdf refused',
          );
          throw err;
        }
        const base = q.fileName.replace(/\.pdf$/i, '');
        const created = await scoped(auth, (tx) =>
          createDocument(tx, a, {
            workspaceId: q.workspaceId,
            source: 'pdf',
            ...(q.title !== undefined ? { title: q.title } : {}),
            fallbackTitle: derivedTitle(base, 'Documento PDF'),
            content: text.content,
            truncated: text.truncated,
            fileName: q.fileName.replace(CONTROL_ALL, '').trim() || 'documento.pdf',
          }),
        );
        return reply.code(201).send(created);
      }),
    );
  });
}
