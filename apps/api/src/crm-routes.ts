import {
  applyTagSuggestion,
  assertSuggestionFilter,
  type ContactChanged,
  contactActivity,
  createContact,
  createField,
  createTag,
  deleteContact,
  deleteField,
  deleteTag,
  dismissDuplicate,
  dismissTagPair,
  dismissTagSuggestion,
  exportContacts,
  FIELD_TYPES,
  getContact,
  IMPORT_MAX_BYTES,
  InboxError,
  importContacts,
  listContacts,
  listDuplicates,
  listFields,
  listTagSuggestions,
  listTags,
  mergeContacts,
  mergeTags,
  previewMerge,
  setContactAi,
  setContactBotDisabled,
  setContactTag,
  type Tx,
  updateContact,
  updateField,
  updateTag,
} from '@superbaileys/db';
import type { RealtimeEvent } from '@superbaileys/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { type Auth, agencyOf } from './session.js';

// CRM routes (08-crm). Rules live in `@superbaileys/db` contacts.ts; these only parse, scope
// (AD-018) and publish realtime after the commit (door 3).

export interface CrmRouteContext {
  authed: <T>(
    fn: (req: FastifyRequest, reply: FastifyReply, auth: Auth) => Promise<T>,
  ) => (req: FastifyRequest, reply: FastifyReply) => Promise<T | FastifyReply>;
  scoped: <T>(auth: Auth, fn: (tx: Tx) => Promise<T>) => Promise<T>;
  idParam: (req: FastifyRequest) => string;
  publish: (e: RealtimeEvent) => Promise<unknown>;
  /** Deletes a contact's stored photo; never fails (61-crm-tools S4). */
  removePhoto?: ((key: string) => Promise<void>) | undefined;
}

const uuid = z.string().uuid();

const listQuery = z.object({
  companyId: uuid.optional(),
  q: z.string().max(100).optional(),
  tagId: uuid.optional(),
  suggestionId: uuid.optional(),
  page: z.coerce.number().int().min(1).max(100_000).optional(),
});

const patchBody = z
  .object({
    name: z.string().max(1000).nullable().optional(),
    /** 60-contact-merge criterion 17. */
    phone: z.string().max(100).nullable().optional(),
    fields: z
      .record(
        z.string().max(60),
        z.union([
          z.string().max(5000),
          z.number(),
          z.boolean(),
          z.array(z.string().max(200)).max(100),
          z.null(),
        ]),
      )
      .optional(),
    /** "Don't use bot" (11-bot criterion 30). */
    botDisabled: z.boolean().optional(),
    /** "AI doesn't change this contact" (34-ai-extra-tools criterion 8). */
    aiAutofillOff: z.boolean().optional(),
    /** "Don't send to AI" (93-privacy criterion 30). */
    aiOff: z.boolean().optional(),
  })
  .strict();

const newContactBody = z
  .object({ companyId: uuid, name: z.string().max(1000), phone: z.string().max(100) })
  .strict();
const importQuery = z.object({
  companyId: uuid,
  dryRun: z.enum(['0', '1']).optional(),
  fileName: z.string().max(1000).optional(),
});

const exportBody = z
  .object({
    companyId: uuid,
    q: z.string().max(200).optional(),
    tagId: uuid.optional(),
    suggestionId: uuid.optional(),
  })
  .strict();

const mergeBody = z.object({ otherId: uuid, version: z.string().max(100) }).strict();
const pairBody = z.object({ a: uuid, b: uuid }).strict();

const tagBody = z
  .object({ companyId: uuid, name: z.string().max(200), color: z.string() })
  .strict();
const tagPatch = z
  .object({ name: z.string().max(200).optional(), color: z.string().optional() })
  .strict();
const suggestionBody = z
  .object({ name: z.string().max(200).optional(), color: z.string().max(20).optional() })
  .strict();
const keepBody = z.object({ keepId: uuid }).strict();
export const companyQuery = z.object({ companyId: uuid.optional() });
export const fieldBody = z
  .object({
    companyId: uuid,
    key: z.string().max(60),
    label: z.string().max(200),
    type: z.enum(FIELD_TYPES),
    options: z.array(z.string().max(200)).max(200).optional(),
  })
  .strict();
// key and type are not accepted: they never change (criterion 23).
export const fieldPatch = z
  .object({
    label: z.string().max(200).optional(),
    options: z.array(z.string().max(200)).max(200).optional(),
    move: z.enum(['up', 'down']).optional(),
    // 41-base-components criterion 10 (AD-057): the field it lands after, null = first
    after: z.string().uuid().nullable().optional(),
  })
  .strict();

export function registerCrmRoutes(app: FastifyInstance, c: CrmRouteContext): void {
  const { authed, scoped, idParam } = c;

  const param = (req: FastifyRequest, key: string) => {
    const parsed = uuid.safeParse((req.params as Record<string, string | undefined>)[key]);
    if (!parsed.success) throw new InboxError(404, 'not_found');
    return parsed.data;
  };

  /** One event per company after a definition change: every list and panel of it refetches. */
  const changedCompany = (ch: { agencyId: string; companyId: string } | null) =>
    ch ? c.publish({ agencyId: ch.agencyId, companyId: ch.companyId, kind: 'contact' }) : undefined;

  const parse = <T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
  };

  const changedContact = async (ch: ContactChanged | null) => {
    if (!ch) return;
    if (ch.removedPhoto) await c.removePhoto?.(ch.removedPhoto);
    const { agencyId, companyId, contactId } = ch;
    await c.publish({ agencyId, companyId, kind: 'contact', contactId });
  };

  app.get(
    '/contacts',
    authed(async (req, _reply, auth) => {
      const q = parse(listQuery, req.query);
      if (!auth.access.ctx) return { items: [], total: 0, page: 1, pageSize: 50 };
      return scoped(auth, async (tx) => {
        if (q.suggestionId) await assertSuggestionFilter(tx, auth.actor, q.suggestionId);
        return listContacts(tx, {
          ...(q.companyId ? { companyId: q.companyId } : {}),
          ...(q.q ? { q: q.q } : {}),
          ...(q.tagId ? { tagId: q.tagId } : {}),
          ...(q.suggestionId ? { suggestionId: q.suggestionId } : {}),
          ...(q.page ? { page: q.page } : {}),
        });
      });
    }),
  );

  app.post(
    '/contacts',
    authed(async (req, reply, auth) => {
      const body = parse(newContactBody, req.body);
      const created = await scoped(auth, (tx) => createContact(tx, auth.actor, body));
      await changedContact(created);
      return reply.code(201).send({ id: created.contactId });
    }),
  );

  app.delete(
    '/contacts/:id',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      const deleted = await scoped(auth, (tx) => deleteContact(tx, id, auth.actor));
      await changedContact(deleted);
      return reply.code(204).send();
    }),
  );

  // The body is the CSV file itself (door 2), read into memory and never stored (criterion 42a).
  app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(
      '*',
      { parseAs: 'buffer', bodyLimit: IMPORT_MAX_BYTES },
      (_req, body, done) => done(null, body),
    );
    scope.post(
      '/contacts/import',
      { bodyLimit: IMPORT_MAX_BYTES },
      authed(async (req, _reply, auth) => {
        const q = parse(importQuery, req.query);
        const file = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const dryRun = q.dryRun === '1';
        const report = await scoped(auth, (tx) =>
          importContacts(tx, auth.actor, {
            companyId: q.companyId,
            file,
            dryRun,
            ...(q.fileName ? { fileName: q.fileName } : {}),
          }),
        ).catch((err: unknown) => {
          if (err instanceof InboxError) throw err;
          // A failed query carries its parameters (names, phones, field values): log only the
          // database error code, never a cell (criterion 42a).
          const code = (err as { cause?: { code?: unknown }; code?: unknown }).cause?.code;
          throw new Error(`contact import failed${code ? ` (${String(code)})` : ''}`);
        });
        // After the commit only, so a failed import publishes nothing (criterion 39).
        if (!dryRun && (report.created > 0 || report.updated > 0)) {
          await changedCompany({
            agencyId: agencyOf(auth.access, report.company.id),
            companyId: report.company.id,
          });
        }
        return report;
      }),
    );
  });

  // a POST: it leaves an audit row, and the searched text stays out of access logs
  app.post(
    '/contacts/export',
    authed(async (req, reply, auth) => {
      const body = parse(exportBody, req.body);
      const csv = await scoped(auth, async (tx) => {
        if (body.suggestionId) await assertSuggestionFilter(tx, auth.actor, body.suggestionId);
        return exportContacts(tx, auth.actor, body);
      });
      return reply
        .type('text/csv; charset=utf-8')
        .header('content-disposition', 'attachment; filename="contatos.csv"')
        .header('cache-control', 'no-store')
        .send(csv);
    }),
  );

  // ---------------------------------------------------------------- merge (60-contact-merge)

  app.get(
    '/contacts/duplicates',
    authed(async (req, _reply, auth) => {
      const q = parse(z.object({ companyId: uuid }), req.query);
      return scoped(auth, (tx) => listDuplicates(tx, auth.actor, q.companyId));
    }),
  );

  app.post(
    '/contacts/duplicates/dismiss',
    authed(async (req, reply, auth) => {
      const body = parse(pairBody, req.body);
      await changedContact(
        await scoped(auth, (tx) => dismissDuplicate(tx, auth.actor, body.a, body.b)),
      );
      return reply.code(204).send();
    }),
  );

  app.get(
    '/contacts/:id/merge/:otherId',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => previewMerge(tx, auth.actor, idParam(req), param(req, 'otherId'))),
    ),
  );

  app.post(
    '/contacts/:id/merge',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = parse(mergeBody, req.body);
      const done = await scoped(auth, (tx) =>
        mergeContacts(tx, auth.actor, id, body.otherId, body.version),
      );
      await changedContact(done);
      await changedContact({ ...done, contactId: done.removedId, removedPhoto: null });
      for (const conv of done.conversations) await c.publish({ ...conv, kind: 'conversation' });
      if (done.dealsMoved) {
        const { agencyId, companyId } = done;
        await c.publish({ agencyId, companyId, kind: 'deal', contactId: id });
      }
      return scoped(auth, (tx) => getContact(tx, id, auth.actor));
    }),
  );

  app.get(
    '/contacts/:id',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => getContact(tx, idParam(req), auth.actor)),
    ),
  );

  app.patch(
    '/contacts/:id',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = parse(patchBody, req.body);
      const { changed, bot, autofill, ai } = await scoped(auth, async (tx) => ({
        changed:
          body.name !== undefined || body.phone !== undefined || body.fields !== undefined
            ? await updateContact(tx, id, auth.actor, {
                ...(body.name !== undefined ? { name: body.name } : {}),
                ...(body.phone !== undefined ? { phone: body.phone } : {}),
                ...(body.fields !== undefined ? { fields: body.fields } : {}),
              })
            : null,
        bot:
          body.botDisabled !== undefined
            ? await setContactBotDisabled(tx, auth.actor, id, body.botDisabled)
            : null,
        autofill:
          body.aiAutofillOff !== undefined
            ? await setContactAi(tx, auth.actor, id, 'aiAutofillOff', body.aiAutofillOff)
            : null,
        ai:
          body.aiOff !== undefined
            ? await setContactAi(tx, auth.actor, id, 'aiOff', body.aiOff)
            : null,
      }));
      await changedContact(changed);
      if (autofill) await changedContact(autofill);
      if (ai) await changedContact(ai);
      if (bot) {
        await changedContact({ agencyId: bot.agencyId, companyId: bot.companyId, contactId: id });
        for (const conv of bot.conversations) await c.publish({ ...conv, kind: 'message' });
      }
      return scoped(auth, (tx) => getContact(tx, id, auth.actor));
    }),
  );

  app.get(
    '/contacts/:id/activity',
    authed(async (req, _reply, auth) => {
      const before = (req.query as { before?: string }).before;
      if (before !== undefined && !uuid.safeParse(before).success) {
        throw new InboxError(400, 'invalid_request');
      }
      return scoped(auth, (tx) => contactActivity(tx, idParam(req), auth.actor, before));
    }),
  );

  // ---------------------------------------------------------------- tags (S2)

  app.get(
    '/tags',
    authed(async (req, _reply, auth) => {
      const q = parse(companyQuery, req.query);
      if (!auth.access.ctx) return [];
      return scoped(auth, (tx) => listTags(tx, q.companyId));
    }),
  );

  app.post(
    '/tags',
    authed(async (req, reply, auth) => {
      const body = parse(tagBody, req.body);
      const tag = await scoped(auth, (tx) => createTag(tx, auth.actor, body));
      await changedCompany({
        agencyId: agencyOf(auth.access, tag.companyId),
        companyId: tag.companyId,
      });
      return reply.code(201).send(tag);
    }),
  );

  app.patch(
    '/tags/:id',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = parse(tagPatch, req.body);
      const changed = await scoped(auth, (tx) =>
        updateTag(tx, id, auth.actor, {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.color !== undefined ? { color: body.color } : {}),
        }),
      );
      await changedCompany(changed);
      const all = await scoped(auth, (tx) => listTags(tx));
      return all.find((t) => t.id === id) ?? { id };
    }),
  );

  app.delete(
    '/tags/:id',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      await changedCompany(await scoped(auth, (tx) => deleteTag(tx, id, auth.actor)));
      return reply.code(204).send();
    }),
  );

  for (const [method, on] of [
    ['put', true],
    ['delete', false],
  ] as const) {
    app[method](
      '/contacts/:id/tags/:tagId',
      authed(async (req, reply, auth) => {
        const id = idParam(req);
        const tagId = param(req, 'tagId');
        await changedContact(
          await scoped(auth, (tx) => setContactTag(tx, id, tagId, auth.actor, on)),
        );
        return reply.code(204).send();
      }),
    );
  }

  // ---------------------------------------------------------------- suggested tags (64)

  app.get(
    '/tag-suggestions',
    authed(async (req, _reply, auth) => {
      const q = parse(z.object({ companyId: uuid }), req.query);
      return scoped(auth, (tx) => listTagSuggestions(tx, auth.actor, q.companyId));
    }),
  );

  app.post(
    '/tag-suggestions/:id/apply',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = parse(suggestionBody, req.body ?? {});
      const r = await scoped(auth, (tx) => applyTagSuggestion(tx, auth.actor, id, body));
      await changedCompany(r);
      return { tagId: r.tagId, name: r.name, contacts: r.contacts };
    }),
  );

  app.post(
    '/tag-merges/:id/apply',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const { keepId } = parse(keepBody, req.body);
      const r = await scoped(auth, (tx) => mergeTags(tx, auth.actor, id, keepId));
      await changedCompany(r);
      return { tagId: r.tagId, name: r.name, contacts: r.contacts };
    }),
  );

  for (const [path, dismiss] of [
    ['/tag-suggestions/:id/dismiss', dismissTagSuggestion],
    ['/tag-merges/:id/dismiss', dismissTagPair],
  ] as const) {
    app.post(
      path,
      authed(async (req, reply, auth) => {
        await changedCompany(await scoped(auth, (tx) => dismiss(tx, auth.actor, idParam(req))));
        return reply.code(204).send();
      }),
    );
  }

  // ---------------------------------------------------------------- custom fields (S3)

  app.get(
    '/custom-fields',
    authed(async (req, _reply, auth) => {
      const q = parse(companyQuery, req.query);
      if (!auth.access.ctx) return [];
      return scoped(auth, (tx) => listFields(tx, q.companyId));
    }),
  );

  app.post(
    '/custom-fields',
    authed(async (req, reply, auth) => {
      const body = parse(fieldBody, req.body);
      const field = await scoped(auth, (tx) => createField(tx, auth.actor, body));
      await changedCompany({
        agencyId: agencyOf(auth.access, field.companyId),
        companyId: field.companyId,
      });
      return reply.code(201).send(field);
    }),
  );

  app.patch(
    '/custom-fields/:id',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = parse(fieldPatch, req.body);
      const changed = await scoped(auth, (tx) =>
        updateField(tx, id, auth.actor, {
          ...(body.label !== undefined ? { label: body.label } : {}),
          ...(body.options !== undefined ? { options: body.options } : {}),
          ...(body.move !== undefined ? { move: body.move } : {}),
          ...(body.after !== undefined ? { after: body.after } : {}),
        }),
      );
      await changedCompany(changed);
      const all = await scoped(auth, (tx) => listFields(tx));
      return all.find((f) => f.id === id) ?? { id };
    }),
  );

  app.delete(
    '/custom-fields/:id',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      await changedCompany(await scoped(auth, (tx) => deleteField(tx, id, auth.actor)));
      return reply.code(204).send();
    }),
  );
}
