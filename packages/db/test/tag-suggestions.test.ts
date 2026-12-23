// 64-tag-suggestions (AD-083): the AI suggests tags, an admin applies or discards them, and tags
// that look alike are joined without losing what points at them.

import { randomUUID } from 'node:crypto';
import type { CrmTool, Flow } from '@superbaileys/bot-engine';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { updateAiAgent } from '../src/ai.js';
import {
  commitCrmCall,
  currentWrite,
  dryRunCrmTool,
  lockForWrites,
  runCrmTool,
} from '../src/ai-crm.js';
import { createAgent } from '../src/bot-agents.js';
import type { AiCall } from '../src/bot-ai.js';
import { assertFlowTags } from '../src/builder.js';
import { createDb, type DbHandle, type Tx } from '../src/client.js';
import { mergeContacts, previewMerge } from '../src/contact-merge.js';
import {
  createTag,
  deleteTag,
  exportContacts,
  importContacts,
  listContacts,
  TAG_LIMIT,
  updateTag,
} from '../src/contacts.js';
import type { Actor } from '../src/inbox.js';
import {
  agencies,
  aiAgents,
  aiConnections,
  auditLog,
  botAgents,
  botBuilderApplies,
  botRuns,
  companies,
  companyMembers,
  contacts,
  contactTags,
  conversations,
  messages,
  tagMergeSuggestions,
  tagSuggestionContacts,
  tagSuggestions,
  tags,
  users,
  waNumbers,
} from '../src/schema.js';
import {
  applyTagSuggestion,
  assertSuggestionFilter,
  companiesWithTags,
  dismissTagPair,
  dismissTagSuggestion,
  listTagSuggestions,
  mergeTags,
  refreshSimilarTags,
  repointId,
  SUGGESTIONS_OPEN_MAX,
} from '../src/tag-suggestions.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { allowConnections, createTestDatabase, type TestDatabase } from './helpers.js';

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { agency: '', x: '', y: '', number: '', admin: '', ana: '', conn: '' };

const system = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);
const inX = <T>(fn: Parameters<typeof withTenant<T>>[2], companyIds = [id.x]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds }, fn);
const code = (c: string) => expect.objectContaining({ code: c });
const base = () => ({ agencyId: id.agency, companyId: id.x });

const admin: Actor = {
  get id() {
    return id.admin;
  },
  name: 'Dora',
  roleIn: (c) => (c === id.x ? 'admin' : null),
};
const ana: Actor = {
  get id() {
    return id.ana;
  },
  name: 'Ana',
  roleIn: (c) => (c === id.x ? 'agent' : null),
};

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 6 });
  await system(async (tx) => {
    const [a] = await tx.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    if (!a) throw new Error('seed');
    const [x, y] = await tx
      .insert(companies)
      .values(['X', 'Y'].map((name) => ({ agencyId: a.id, name })))
      .returning();
    const [dora, an] = await tx
      .insert(users)
      .values(['Dora', 'Ana'].map((name) => ({ name, email: `${name}@x.com`, passwordHash: 'x' })))
      .returning();
    const [n] = await tx
      .insert(waNumbers)
      .values({ agencyId: a.id, companyId: x?.id as string, label: 'Loja' })
      .returning();
    const [conn] = await tx
      .insert(aiConnections)
      .values({ agencyId: a.id, name: 'C', preset: 'openrouter', baseUrl: 'https://o.ai/v1' })
      .returning();
    await allowConnections(tx);
    await tx.insert(companyMembers).values([
      { agencyId: a.id, companyId: x?.id as string, userId: dora?.id as string, role: 'admin' },
      { agencyId: a.id, companyId: x?.id as string, userId: an?.id as string, role: 'agent' },
    ]);
    Object.assign(id, {
      agency: a.id,
      x: x?.id,
      y: y?.id,
      number: n?.id,
      admin: dora?.id,
      ana: an?.id,
      conn: conn?.id,
    });
  });
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

beforeEach(async () => {
  await system(async (tx) => {
    for (const t of [
      messages,
      botRuns,
      conversations,
      contacts,
      tagSuggestions,
      tags,
      botBuilderApplies,
      botAgents,
      aiAgents,
      auditLog,
    ]) {
      await tx.delete(t);
    }
    await tx.update(companies).set({ aiAutofill: true });
  });
});

let phones = 5511900000000;
async function contact(over: Partial<typeof contacts.$inferInsert> = {}): Promise<string> {
  const phone = String(phones++);
  const [c] = await system((tx) =>
    tx
      .insert(contacts)
      .values({ ...base(), phone, jid: `${phone}@s.whatsapp.net`, ...over })
      .returning(),
  );
  return c?.id as string;
}

/** A contact talking to a bot, and the AI's call in that turn. */
async function chat(over: Partial<typeof contacts.$inferInsert> = {}, crmTags: string[] = []) {
  const contactId = await contact(over);
  const [c] = await system((tx) =>
    tx
      .insert(conversations)
      .values({
        ...base(),
        contactId,
        waNumberId: id.number,
        status: 'open',
        ownerType: 'bot',
        lastMessageAt: new Date(),
      })
      .returning(),
  );
  const [run] = await system((tx) =>
    tx
      .insert(botRuns)
      .values({
        ...base(),
        conversationId: c?.id as string,
        agentName: 'Principal',
        flowVersion: 1,
        turn: 1,
        state: { stepId: null, vars: {}, answers: [], retries: 0 },
      })
      .returning(),
  );
  const ref = { ...base(), conversationId: c?.id as string, runId: run?.id as string, turn: 1 };
  const call = {
    contactId,
    crm: { fields: [], tags: crmTags },
    offered: ['suggest_tag', 'internal_note', ...(crmTags.length ? ['add_tag'] : [])],
    aiAgentName: 'Vendas',
    flowName: 'Principal',
  } as unknown as AiCall;
  const use = (tool: CrmTool, args: Record<string, string>) =>
    runCrmTool(app.db, ref, call, tool, args);
  const suggest = (tag: string, reason?: string) =>
    use('suggest_tag', { tag, ...(reason ? { reason } : {}) });
  const notes = async () =>
    system((tx) =>
      tx.select().from(messages).where(eq(messages.conversationId, ref.conversationId)),
    );
  return { contactId, ref, call, use, suggest, notes };
}

const newTag = async (name: string, on: string[] = []) => {
  const t = await inX((tx) => createTag(tx, admin, { companyId: id.x, name, color: 'red' }));
  if (on.length) {
    await system((tx) =>
      tx.insert(contactTags).values(on.map((contactId) => ({ ...base(), contactId, tagId: t.id }))),
    );
  }
  return t.id;
};
const tagsOn = async (contactId: string) =>
  (
    await system((tx) =>
      tx
        .select({ name: tags.name })
        .from(contactTags)
        .innerJoin(tags, eq(tags.id, contactTags.tagId))
        .where(eq(contactTags.contactId, contactId)),
    )
  )
    .map((t) => t.name)
    .sort();
const list = () => inX((tx) => listTagSuggestions(tx, admin, id.x));
const idOf = async (name: string) =>
  (await list()).names.find((n) => n.name === name)?.id as string;
const actions = async (action: string) =>
  system((tx) => tx.select().from(auditLog).where(eq(auditLog.action, action)));

describe('S1: the AI suggests', () => {
  it('links the contact, writes one signed note and creates no tag (1, 3)', async () => {
    const a = await chat();
    const r = await a.suggest('Quer  desconto', 'pediu\n10% no atacado');
    expect(r).toMatchObject({
      ok: true,
      content: 'feito: Etiqueta sugerida à equipe: Quer desconto',
      contactChanged: true,
      noteAdded: true,
    });
    const [note, ...more] = await a.notes();
    expect(more).toEqual([]);
    expect(note).toMatchObject({
      direction: 'internal',
      kind: 'note',
      authorType: 'bot',
      text: 'Etiqueta sugerida: Quer desconto\nMotivo: pediu 10% no atacado',
      payload: { aiNote: true, tagSuggestion: true, aiAgentName: 'Vendas', flowName: 'Principal' },
    });
    // the same turn again, in another spelling
    const again = await a.suggest('quer DESCONTOS');
    expect(again).toMatchObject({ ok: true });
    expect(again.noteAdded).toBeUndefined();
    expect(await a.notes()).toHaveLength(1);

    const b = await chat();
    await b.suggest('quer descontos');
    expect(await list()).toMatchObject({
      names: [{ name: 'Quer desconto', contacts: 2 }],
      full: false,
      pairs: [],
    });
    expect(await system((tx) => tx.select().from(tags))).toEqual([]);
    expect(await tagsOn(a.contactId)).toEqual([]);
  });

  it.each([
    '',
    'x'.repeat(41),
    'ana@x.com',
    'veja www.loja.com',
    'bit.ly/promo',
    'loja.com.br',
    'Pedido 12345',
    '123.456.789-00',
    '11 9 8765 4321',
    'ana  SOUZA',
    'a\u0007b',
  ])('refuses "%s" (2)', async (name) => {
    const a = await chat({ name: 'Ana Souza' });
    expect(await a.suggest(name)).toMatchObject({ ok: false });
    expect(await a.notes()).toEqual([]);
    expect(await system((tx) => tx.select().from(tagSuggestions))).toEqual([]);
  });

  it('refuses a long reason and writes nothing (2)', async () => {
    const a = await chat();
    expect(await a.suggest('Atacado', 'x'.repeat(301))).toMatchObject({ ok: false });
    expect((await list()).names).toEqual([]);
  });

  it('stops at 3 a run, apart from the 3 internal notes (4)', async () => {
    const a = await chat();
    for (const n of ['Um tema', 'Dois temas', 'Três temas']) {
      expect(await a.suggest(n)).toMatchObject({ ok: true });
    }
    expect((await a.suggest('Quatro temas')).content).toContain('limite de sugestões');
    // done already, so the limit does not matter
    expect(await a.suggest('Um tema')).toMatchObject({ ok: true });
    expect((await list()).names).toHaveLength(3);
    expect(await a.use('internal_note', { text: 'Resumo' })).toMatchObject({ noteAdded: true });
  });

  it('stops at the open names of the company, not at those already open (4, 8)', async () => {
    const other = await contact();
    await system(async (tx) => {
      const rows = await tx
        .insert(tagSuggestions)
        .values(
          Array.from({ length: SUGGESTIONS_OPEN_MAX + 1 }, (_, i) => ({
            ...base(),
            name: `Nome ${i}`,
            nameKey: `nome${i}`,
          })),
        )
        .returning();
      // the last one lost its contacts: neither listed nor counted
      await tx
        .insert(tagSuggestionContacts)
        .values(
          rows
            .slice(0, SUGGESTIONS_OPEN_MAX)
            .map((s) => ({ ...base(), suggestionId: s.id, contactId: other })),
        );
    });
    expect(await list()).toMatchObject({ full: true });
    expect((await list()).names).toHaveLength(SUGGESTIONS_OPEN_MAX);
    const a = await chat();
    expect((await a.suggest('Novo tema')).content).toContain('sugestões demais');
    expect(await a.suggest('Nome 3')).toMatchObject({ ok: true });
  });

  it('a discarded name is quiet for 30 days, then opens with the new contact only (5, 10)', async () => {
    const a = await chat();
    await a.suggest('Atacado');
    const sid = await idOf('Atacado');
    await inX((tx) => dismissTagSuggestion(tx, admin, sid));
    expect((await list()).names).toEqual([]);
    expect(await actions('tag.suggestion_dismiss')).toHaveLength(1);
    const b = await chat();
    expect((await b.suggest('atacado')).content).toContain('já descartou');
    expect(await b.notes()).toEqual([]);
    const days = (n: number) =>
      system((tx) =>
        tx
          .update(tagSuggestions)
          .set({ dismissedAt: sql`now() - make_interval(days => ${n}::int)` })
          .where(eq(tagSuggestions.id, sid)),
      );
    await days(29);
    expect(await b.suggest('atacado')).toMatchObject({ ok: false });
    await days(31);
    expect(await b.suggest('atacado')).toMatchObject({ ok: true });
    expect((await list()).names).toMatchObject([{ id: sid, name: 'atacado', contacts: 1 }]);
  });

  it('an existing tag is not suggested; one the agent may add is pointed out (5)', async () => {
    const vip = await newTag('Cliente VIP');
    const a = await chat();
    expect((await a.suggest('clientes vips')).content).toBe(
      'erro: já existe uma etiqueta igual ou parecida',
    );
    const b = await chat({}, [vip]);
    expect((await b.suggest('clientes vips')).content).toBe(
      'erro: a etiqueta Cliente VIP já existe; use add_tag',
    );
    expect((await list()).names).toEqual([]);
  });

  it('a switch turned off mid-turn refuses the write (6)', async () => {
    const off = await chat({ aiAutofillOff: true });
    expect((await off.suggest('Atacado')).content).toContain('preenchimento automático desligado');
    const a = await chat();
    await system((tx) => tx.update(companies).set({ aiAutofill: false }));
    expect(await a.suggest('Atacado')).toMatchObject({ ok: false });
    expect((await list()).names).toEqual([]);
  });

  it('a planned turn writes it only at the commit (7)', async () => {
    const a = await chat();
    const args = { tag: 'Atacado' };
    expect(await dryRunCrmTool(app.db, a.ref, a.call, 'suggest_tag', args, [])).toMatchObject({
      ok: true,
    });
    expect((await list()).names).toEqual([]);
    expect(await a.notes()).toEqual([]);
    await inX((tx) => commitCrmCall(tx, a.ref, a.call, { tool: 'suggest_tag', args }));
    expect((await list()).names).toMatchObject([{ name: 'Atacado', contacts: 1 }]);
  });

  it('two AI turns with one new name at once make one suggestion', async () => {
    const chats = await Promise.all([chat(), chat(), chat()]);
    const out = await Promise.all(chats.map((c) => c.suggest('Atacado')));
    expect(out.every((r) => r.ok)).toBe(true);
    expect((await list()).names).toMatchObject([{ contacts: 3 }]);
  });

  it('merging contacts keeps the suggestions of both (7)', async () => {
    const [a, b] = [await chat(), await chat({ jid: null, phone: null, lid: '99@lid' })];
    await a.suggest('Atacado');
    await b.suggest('Atacado');
    await b.suggest('Quer nota fiscal');
    const { version } = await inX((tx) => previewMerge(tx, admin, a.contactId, b.contactId));
    await inX((tx) => mergeContacts(tx, admin, a.contactId, b.contactId, version));
    expect((await list()).names.map((n) => [n.name, n.contacts])).toEqual([
      ['Atacado', 1],
      ['Quer nota fiscal', 1],
    ]);
  });
});

describe('S2: deciding', () => {
  it('only admins of the company see and use suggestions (8)', async () => {
    const a = await chat();
    await a.suggest('Atacado');
    const sid = await idOf('Atacado');
    const stranger: Actor = { ...ana, id: id.ana, name: 'Z', roleIn: () => null };
    await expect(inX((tx) => listTagSuggestions(tx, ana, id.x))).rejects.toEqual(code('forbidden'));
    for (const fn of [
      (tx: never, who: Actor) => assertSuggestionFilter(tx, who, sid),
      (tx: never, who: Actor) => applyTagSuggestion(tx, who, sid),
      (tx: never, who: Actor) => dismissTagSuggestion(tx, who, sid),
    ]) {
      await expect(inX((tx) => fn(tx as never, ana) as Promise<unknown>)).rejects.toEqual(
        code('forbidden'),
      );
      await expect(
        inX((tx) => fn(tx as never, stranger) as Promise<unknown>, [id.y]),
      ).rejects.toEqual(code('not_found'));
    }
  });

  it('filters the contacts list and the export (8)', async () => {
    const a = await chat({ name: 'Ana' });
    await contact({ name: 'Bia' });
    await a.suggest('Atacado');
    const suggestionId = await idOf('Atacado');
    const page = await inX((tx) => listContacts(tx, { suggestionId }));
    expect(page.items.map((c) => c.name)).toEqual(['Ana']);
    const csv = await inX((tx) => exportContacts(tx, admin, { companyId: id.x, suggestionId }));
    expect(csv).toContain('Ana');
    expect(csv).not.toContain('Bia');
  });

  it('applying creates the tag with the corrected name on every contact, once (9)', async () => {
    const [a, b] = [await chat(), await chat()];
    await a.suggest('Quer desconto');
    await b.suggest('Quer desconto');
    const sid = await idOf('Quer desconto');
    const r = await inX((tx) =>
      applyTagSuggestion(tx, admin, sid, { name: 'Desconto', color: 'green' }),
    );
    expect(r).toMatchObject({ name: 'Desconto', contacts: 2 });
    expect(await tagsOn(a.contactId)).toEqual(['Desconto']);
    expect(await tagsOn(b.contactId)).toEqual(['Desconto']);
    expect((await list()).names).toEqual([]);
    expect(await actions('contact.tag_add')).toHaveLength(2);
    expect((await actions('tag.suggestion_apply'))[0]?.detail).toEqual({
      suggested: 'Quer desconto',
      name: 'Desconto',
      contacts: 2,
    });
    await expect(inX((tx) => applyTagSuggestion(tx, admin, sid))).rejects.toEqual(
      code('not_found'),
    );
    // the old name does not come back while its tag lives (5)
    const c = await chat();
    expect((await c.suggest('Quer desconto')).content).toContain('já existe');
    await system((tx) => tx.delete(tags));
    expect(await c.suggest('Quer desconto')).toMatchObject({ ok: true });
  });

  it('uses the tag that has the name; at the limit nothing changes (9)', async () => {
    const a = await chat();
    await a.suggest('Atacado');
    await a.suggest('Varejo');
    const tag = await newTag('Revenda', [a.contactId]);
    const r = await inX(async (tx) =>
      applyTagSuggestion(tx, admin, await idOf('Atacado'), { name: 'REVENDA', color: 'blue' }),
    );
    expect(r).toMatchObject({ tagId: tag, name: 'Revenda', contacts: 0 });
    await system((tx) =>
      tx.insert(tags).values(
        Array.from({ length: TAG_LIMIT - 1 }, (_, i) => ({
          ...base(),
          name: `T${i}`,
          color: 'gray',
        })),
      ),
    );
    const retail = await idOf('Varejo');
    await expect(inX((tx) => applyTagSuggestion(tx, admin, retail))).rejects.toEqual(
      code('limit_reached'),
    );
    expect(await tagsOn(a.contactId)).toEqual(['Revenda']);
    expect(await idOf('Varejo')).toBe(retail);
  });

  it('two applies at once and AI turns on the same contacts lose nothing (9)', async () => {
    const chats = await Promise.all(Array.from({ length: 6 }, () => chat()));
    await Promise.all(chats.slice(0, 5).map((c) => c.suggest('Atacado')));
    const sid = await idOf('Atacado');
    const settled = await Promise.allSettled([
      inX((tx) => applyTagSuggestion(tx, admin, sid)),
      inX((tx) => applyTagSuggestion(tx, admin, sid)),
      ...chats.map((c) => c.suggest('Varejo')),
      ...chats.map((c) => c.suggest('Atacado')),
    ]);
    const applies = settled.slice(0, 2);
    expect(applies.filter((r) => r.status === 'fulfilled').length).toBeLessThanOrEqual(1);
    for (const r of applies) {
      if (r.status === 'rejected') expect(['not_found', 'tags_changed']).toContain(r.reason.code);
    }
    // no deadlock and no database error in an AI turn
    for (const r of settled.slice(2)) expect(r.status).toBe('fulfilled');
    expect(await system((tx) => tx.select().from(tags))).toHaveLength(
      applies.some((r) => r.status === 'fulfilled') ? 1 : 0,
    );
  });

  it('applying while a file with the same contacts is imported does not deadlock (9)', async () => {
    const chats = await Promise.all(Array.from({ length: 4 }, () => chat()));
    for (const c of chats) await c.suggest('Atacado');
    const rows = await system((tx) => tx.select().from(contacts));
    const csv = ['nome;telefone;etiquetas', ...rows.map((r, i) => `N${i};${r.phone};Lista`)];
    const sid = await idOf('Atacado');
    await Promise.all([
      inX((tx) => applyTagSuggestion(tx, admin, sid)),
      inX((tx) =>
        importContacts(tx, admin, {
          companyId: id.x,
          file: Buffer.from(csv.join('\n')),
          dryRun: false,
        }),
      ),
    ]);
    expect(await tagsOn(chats[0]?.contactId as string)).toEqual(['Atacado', 'Lista']);
  });
});

describe('S3: similar tags', () => {
  const sweep = () => refreshSimilarTags(app.db, base());
  const pairs = async () => (await list()).pairs;

  it('lists companies with tags to compare, active ones only (11)', async () => {
    await newTag('VIP');
    expect(await companiesWithTags(app.db)).toEqual([]);
    await newTag('Atacado');
    expect(await companiesWithTags(app.db)).toEqual([base()]);
    await system((tx) => tx.update(companies).set({ status: 'archived' }));
    expect(await companiesWithTags(app.db)).toEqual([]);
    await system((tx) => tx.update(companies).set({ status: 'active' }));
  });

  it('stores the pairs once and drops what stopped being alike (11, 12)', async () => {
    const people = [await contact(), await contact()];
    const vip = await newTag('Cliente VIP');
    await newTag('VIP', people);
    await newTag('Atacado');
    expect(await sweep()).toBe(true);
    expect(await sweep()).toBe(false);
    const [pair, ...more] = await pairs();
    expect(more).toEqual([]);
    expect(pair).toMatchObject({
      reason: 'words',
      both: 0,
      tags: [
        { name: 'VIP', contacts: 2 },
        { name: 'Cliente VIP', contacts: 0 },
      ],
    });
    await inX((tx) => updateTag(tx, vip, admin, { name: 'Especial' }));
    expect(await pairs()).toEqual([]);
    expect(await sweep()).toBe(false);
  });

  it('a pair kept apart comes back after 90 days; a rename forgets it (12)', async () => {
    const vip = await newTag('Cliente VIP');
    await newTag('VIP');
    await sweep();
    const [pair] = await pairs();
    await expect(inX((tx) => dismissTagPair(tx, ana, pair?.id as string))).rejects.toEqual(
      code('forbidden'),
    );
    await inX((tx) => dismissTagPair(tx, admin, pair?.id as string));
    expect(await sweep()).toBe(false);
    expect(await pairs()).toEqual([]);
    const age = (n: number) =>
      system((tx) =>
        tx
          .update(tagMergeSuggestions)
          .set({ dismissedAt: sql`now() - make_interval(days => ${n}::int)` }),
      );
    await age(89);
    expect(await sweep()).toBe(false);
    await age(91);
    expect(await sweep()).toBe(true);
    expect(await pairs()).toHaveLength(1);
    await inX((tx) => dismissTagPair(tx, admin, pair?.id as string));
    await inX((tx) => updateTag(tx, vip, admin, { name: 'Clientes VIP' }));
    expect(await sweep()).toBe(true);
  });

  const flowWith = (tag: string): Flow =>
    ({
      version: 2,
      start: 'cond',
      steps: {
        cond: {
          type: 'condition',
          when: { source: 'tag', key: tag, op: 'has_tag' },
          yes: 'marca',
          no: 'marca',
        },
        marca: { type: 'tag', tagId: tag, next: 'fim' },
        fim: { type: 'end' },
      },
    }) as unknown as Flow;

  /** VIP stays, Vips goes; both contacts, a flow, an agent, a run and a builder copy use Vips. */
  async function scene() {
    const [one, two] = [await contact(), await contact()];
    const keep = await newTag('VIP', [one]);
    const other = await newTag('Vips', [one, two]);
    const flow = (await inX((tx) => createAgent(tx, admin, { companyId: id.x, name: 'Principal' })))
      .id;
    await system((tx) =>
      tx
        .update(botAgents)
        .set({ flow: flowWith(other) })
        .where(eq(botAgents.id, flow)),
    );
    const [agent] = await system((tx) =>
      tx
        .insert(aiAgents)
        .values({
          ...base(),
          name: 'Vendas',
          connectionId: id.conn,
          model: 'm1',
          instructions: 'Seja breve.',
          crm: { fields: [], tags: [other, keep] },
        })
        .returning(),
    );
    const [copy] = await system((tx) =>
      tx
        .insert(botBuilderApplies)
        .values({
          ...base(),
          items: [{ kind: 'agent', before: { crm: { fields: [], tags: [keep, other] } } }],
        })
        .returning(),
    );
    await sweep();
    const [pair] = await pairs();
    return {
      one,
      two,
      keep,
      other,
      flow,
      agent: agent?.id as string,
      copy: copy?.id as string,
      pair: pair?.id as string,
    };
  }
  const get = async <T extends typeof botAgents | typeof aiAgents | typeof botBuilderApplies>(
    table: T,
    rowId: string,
  ) =>
    (
      await system((tx) =>
        tx
          .select()
          .from(table as typeof botAgents)
          .where(eq(table.id, rowId)),
      )
    )[0];

  it('joining moves contacts, flows, picks, the undo copy and the removed name (13)', async () => {
    const s = await scene();
    expect((await pairs())[0]).toMatchObject({
      both: 1,
      tags: [
        { name: 'Vips', contacts: 2, flows: ['Principal'], agents: ['Vendas'] },
        { name: 'VIP', contacts: 1, flows: [], agents: ['Vendas'] },
      ],
    });
    const before = await get(botAgents, s.flow);
    await expect(inX((tx) => mergeTags(tx, ana, s.pair, s.keep))).rejects.toEqual(
      code('forbidden'),
    );
    await expect(inX((tx) => mergeTags(tx, admin, s.pair, randomUUID()))).rejects.toEqual(
      code('invalid_request'),
    );
    const r = await inX((tx) => mergeTags(tx, admin, s.pair, s.keep));
    expect(r).toMatchObject({ tagId: s.keep, name: 'VIP', contacts: 1 });
    expect(await tagsOn(s.one)).toEqual(['VIP']);
    expect(await tagsOn(s.two)).toEqual(['VIP']);
    const flow = await get(botAgents, s.flow);
    expect(flow?.flow).toEqual(flowWith(s.keep));
    expect(flow?.updatedAt).toEqual(before?.updatedAt);
    expect((await get(aiAgents, s.agent)) as unknown).toMatchObject({
      crm: { fields: [], tags: [s.keep] },
    });
    expect((await get(botBuilderApplies, s.copy)) as unknown).toMatchObject({
      items: [{ before: { crm: { tags: [s.keep] } } }],
    });
    expect(await pairs()).toEqual([]);
    expect((await actions('tag.merge'))[0]?.detail).toEqual({
      name: 'VIP',
      other: 'Vips',
      contacts: 1,
    });
    // the agent that had both can still be saved
    const master = { ...admin, id: id.admin, agencyId: id.agency, isMaster: true };
    await inX((tx) => updateAiAgent(tx, master as never, s.agent, { name: 'Vendas 2' }));
    await expect(inX((tx) => mergeTags(tx, admin, s.pair, s.keep))).rejects.toEqual(
      code('not_found'),
    );
  });

  it('the name that went is not suggested again, even when it is quite different (5, 13)', async () => {
    await newTag('Cliente VIP');
    const keep = await newTag('VIP');
    await sweep();
    const [pair] = await pairs();
    await inX((tx) => mergeTags(tx, admin, pair?.id as string, keep));
    const a = await chat();
    expect((await a.suggest('Clientes VIP')).content).toContain('já existe');
  });

  it.each([
    ['now', { tool: 'add_tag', args: { tag: 'vips' } }, { tag: 'VIP' }],
    // planned before the tools were renamed (95-english-terms 4)
    ['before', { tool: 'adicionar_etiqueta', args: { etiqueta: 'vips' } }, { etiqueta: 'VIP' }],
  ])(
    'a tag write that waits for a simulated reply uses the tag that stays: names of %s (13)',
    async (_, write, args) => {
      const s = await scene();
      const a = await chat({}, [s.other]);
      const call = { ...a.call, offered: ['add_tag'] };
      await system((tx) =>
        tx
          .update(botRuns)
          .set({
            state: {
              pending: {
                turnId: 't',
                call,
                crm: [write],
                effects: [{ type: 'addTag', tagId: s.other }],
              },
            },
          })
          .where(eq(botRuns.id, a.ref.runId)),
      );
      await inX((tx) => mergeTags(tx, admin, s.pair, s.keep));
      const [run] = await system((tx) =>
        tx.select().from(botRuns).where(eq(botRuns.id, a.ref.runId)),
      );
      const { pending } = (run as { state: unknown }).state as {
        pending: {
          call: AiCall;
          crm: { tool: CrmTool; args: Record<string, string> }[];
          effects: unknown;
        };
      };
      expect(pending.effects).toEqual([{ type: 'addTag', tagId: s.keep }]);
      const [d] = pending.crm;
      if (!d) throw new Error('no deferred write');
      expect(d).toEqual({ tool: write.tool, args });
      expect(
        await inX((tx) => commitCrmCall(tx, a.ref, pending.call, currentWrite(d))),
      ).toMatchObject({
        ok: true,
      });
      expect(await tagsOn(a.contactId)).toEqual(['VIP']);
    },
  );

  it('joining while AI turns tag the same contacts does not deadlock (13)', async () => {
    const s = await scene();
    const chats = await Promise.all(Array.from({ length: 6 }, () => chat({}, [s.other, s.keep])));
    await system(async (tx) => {
      for (const c of chats) {
        await tx.insert(contactTags).values({ ...base(), contactId: c.contactId, tagId: s.other });
        await tx
          .update(botRuns)
          .set({ state: { note: s.other } })
          .where(eq(botRuns.id, c.ref.runId));
      }
    });
    const [merge, ...turns] = await Promise.allSettled([
      inX((tx) => mergeTags(tx, admin, s.pair, s.keep)),
      ...chats.map((c) => c.use('add_tag', { tag: 'VIP' })),
      ...chats.map((c) => c.suggest('Atacado')),
    ]);
    if (merge?.status === 'rejected') expect(merge.reason).toEqual(code('tags_changed'));
    for (const t of turns) expect(t.status).toBe('fulfilled');
    if (merge?.status === 'fulfilled') {
      for (const c of chats) expect(await tagsOn(c.contactId)).toEqual(['VIP']);
    }
  });

  /** A transaction that stops after `first` until `go` is called. */
  const paused = (first: (tx: Tx) => Promise<unknown>, then: (tx: Tx) => Promise<unknown>) => {
    let go = () => {};
    let ready = () => {};
    const gate = new Promise<void>((r) => {
      go = r;
    });
    const started = new Promise<void>((r) => {
      ready = r;
    });
    const done = inX(async (tx) => {
      await first(tx);
      ready();
      await gate;
      return then(tx);
    });
    return { started, go, done };
  };
  const soon = () => new Promise((r) => setTimeout(r, 150));

  /** Waits until `n` transactions of this database wait for a lock. */
  const waiting = async (n: number) => {
    for (let i = 0; i < 200; i++) {
      const [row] = await system((tx) =>
        tx.execute<{ n: number }>(sql`
          select count(*)::int as n from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'
        `),
      );
      if ((row?.n ?? 0) >= n) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`never ${n} waiting`);
  };

  it.each(['keep', 'other'] as const)(
    'joining against a planned turn that adds the %s tag and suggests another does not deadlock (13)',
    async (which) => {
      const s = await scene();
      const a = await chat({}, [s[which]]);
      const crm = [
        {
          tool: 'add_tag' as const,
          args: { tag: which === 'keep' ? 'VIP' : 'Vips' },
        },
        { tool: 'suggest_tag' as const, args: { tag: 'Atacado' } },
      ];
      const call = { ...a.call, offered: ['add_tag', 'suggest_tag'] };
      const [add, ask] = crm;
      if (!add || !ask) throw new Error('writes');
      const turn = paused(
        async (tx) => {
          await lockForWrites(tx, a.ref, crm);
          expect(await commitCrmCall(tx, a.ref, call, add)).toMatchObject({ ok: true });
        },
        (tx) => commitCrmCall(tx, a.ref, call, ask),
      );
      await turn.started;
      const join = inX((tx) => mergeTags(tx, admin, s.pair, s.keep)).catch((e) => e);
      await soon();
      turn.go();
      expect(await turn.done).toMatchObject({ ok: true });
      const r = await join;
      if (which === 'keep') expect(r).toMatchObject({ name: 'VIP' });
      // the contact that got the tag meanwhile was not held: ask again
      else expect(r).toEqual(code('tags_changed'));
    },
  );

  it('a write the AI already did in memory follows the tag that was joined (13)', async () => {
    const s = await scene();
    const a = await chat({}, [s.other]);
    const call = { ...a.call, offered: ['add_tag'] };
    const args = { tag: 'Vips' };
    expect(await dryRunCrmTool(app.db, a.ref, call, 'add_tag', args, [])).toMatchObject({
      ok: true,
    });
    await inX((tx) => mergeTags(tx, admin, s.pair, s.keep));
    const d = { tool: 'add_tag' as const, args };
    expect(await inX((tx) => commitCrmCall(tx, a.ref, call, d))).toMatchObject({ ok: true });
    expect(await tagsOn(a.contactId)).toEqual(['VIP']);
    // not when the agent no longer picks it
    await system((tx) => tx.update(aiAgents).set({ crm: { fields: [], tags: [] } }));
    expect(await inX((tx) => commitCrmCall(tx, a.ref, call, d))).toMatchObject({ ok: false });
  });

  it('joining and deleting the tag at once: one of them answers, no deadlock (13)', async () => {
    const s = await scene();
    const [join, drop] = await Promise.allSettled([
      inX((tx) => mergeTags(tx, admin, s.pair, s.keep)),
      inX((tx) => deleteTag(tx, s.other, admin)),
    ]);
    for (const r of [join, drop]) {
      if (r.status === 'rejected') expect(['not_found', 'tags_changed']).toContain(r.reason.code);
    }
    expect([join, drop].some((r) => r.status === 'fulfilled')).toBe(true);
  });

  it('a delete that comes while a join waits for the AI agent does not deadlock (13)', async () => {
    const s = await scene();
    // somebody is saving the agent, so the join waits for it before it reaches the tags
    const save = paused(
      (tx) => tx.select().from(aiAgents).for('update'),
      async () => undefined,
    );
    await save.started;
    const join = inX((tx) => mergeTags(tx, admin, s.pair, s.keep)).catch((e) => e);
    await waiting(1);
    const drop = inX((tx) => deleteTag(tx, s.other, admin)).catch((e) => e);
    await waiting(2);
    save.go();
    await save.done;
    expect(await join).toMatchObject({ name: 'VIP' });
    expect(await drop).toEqual(code('not_found'));
  });

  it('a name suggested before somebody created its tag is closed by the join (5, 13)', async () => {
    const a = await chat();
    await a.suggest('Vips');
    await scene();
    const s = (await list()).pairs[0];
    const keep = s?.tags.find((t) => t.name === 'VIP')?.id as string;
    await inX((tx) => mergeTags(tx, admin, s?.id as string, keep));
    expect((await list()).names).toEqual([]);
    const b = await chat();
    expect((await b.suggest('vips')).content).toContain('já existe');
  });

  it('a flow save that waits for a join sees its result (14)', async () => {
    const s = await scene();
    const join = paused(
      (tx) => mergeTags(tx, admin, s.pair, s.keep),
      async () => undefined,
    );
    await join.started;
    const save = inX((tx) => assertFlowTags(tx, s.flow, flowWith(s.other))).catch((e) => e);
    await soon();
    join.go();
    await join.done;
    expect(await save).toEqual(code('invalid_flow'));
  });

  it('a flow saved with the tag that went is refused; its other steps are not looked at (14)', async () => {
    const s = await scene();
    const stale = flowWith(s.other);
    await inX((tx) => assertFlowTags(tx, s.flow, stale));
    await inX((tx) => mergeTags(tx, admin, s.pair, s.keep));
    await expect(inX((tx) => assertFlowTags(tx, s.flow, stale))).rejects.toMatchObject({
      code: 'invalid_flow',
    });
    await inX((tx) => assertFlowTags(tx, s.flow, flowWith(s.keep)));
    // a step that was already broken stays savable
    await system((tx) => tx.delete(tags).where(and(eq(tags.id, s.keep))));
    await inX((tx) => assertFlowTags(tx, s.flow, flowWith(s.keep)));
  });
});

it('repointId keeps the rest of a list and the order', () => {
  expect(repointId({ a: ['x', 'b', 'c'], d: 'b', e: [1, 1, null] }, 'b', 'c')).toEqual({
    a: ['x', 'c'],
    d: 'c',
    e: [1, 1, null],
  });
});
