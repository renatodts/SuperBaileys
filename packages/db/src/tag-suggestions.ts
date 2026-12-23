import { currentArgs, currentToolId, foldName, linksIn } from '@superbaileys/bot-engine';
import { and, asc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { Db, Tx } from './client.js';
import {
  assertCanManage,
  CONTROL_CHARS,
  cleanTagName,
  createTag,
  TAG_NAME_MAX,
  type TagView,
} from './contacts.js';
import { type Actor, InboxError } from './inbox.js';
import {
  aiAgents,
  auditLog,
  botAgents,
  botBuilderApplies,
  botRuns,
  companies,
  contacts,
  contactTags,
  conversations,
  tagMergeSuggestions,
  tagSuggestionContacts,
  tagSuggestions,
  tags,
} from './schema.js';
import { type AlikeReason, tagKey, tagsAlike } from './tag-similar.js';
import { withTenant } from './tenant.js';

// Tags the AI suggests and similar tags to join (64-tag-suggestions, AD-083). The AI never writes
// `tags`: an admin applies a suggested name or joins a pair.
//
// Locks. Who holds a contact may take only the suggestions lock. Applying: `tags:` lock (as the
// import), contacts by id, suggestions lock. Joining: see `mergeTags`.

export const SUGGESTIONS_PER_RUN = 3;
/** Open names of a company; beyond it the AI waits for the team to decide. */
export const SUGGESTIONS_OPEN_MAX = 100;
export const SUGGESTION_REASON_MAX = 300;
/** A discarded name stays quiet this long, and a pair kept apart this long. */
export const NAME_QUIET_DAYS = 30;
export const PAIR_QUIET_DAYS = 90;
export const PAIRS_LISTED = 100;

type Tenant = { agencyId: string; companyId: string };
type Suggestion = typeof tagSuggestions.$inferSelect;

export const lockSuggestions = (tx: Tx, companyId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`tag-suggestions:${companyId}`}))`);
const lockTags = (tx: Tx, companyId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`tags:${companyId}`}))`);
const quietSince = (days: number) => sql`now() - make_interval(days => ${days}::int)`;
const gone = () => new InboxError(404, 'not_found');
const moved = () => new InboxError(409, 'tags_changed');

/** A name that could be a person's data is never a tag (criterion 2). */
function personal(name: string, contactName: string | null): boolean {
  return (
    name.includes('@') ||
    linksIn(name).length > 0 ||
    /www\./i.test(name) ||
    /\d{5}/.test(name) ||
    name.replace(/\D/g, '').length >= 8 ||
    (!!contactName?.trim() && foldName(contactName) === foldName(name))
  );
}

export type Suggested =
  | { kind: 'added' | 'already'; name: string }
  | { kind: 'invalid' | 'dismissed' | 'full' }
  | { kind: 'exists'; tag: TagView };

/**
 * Links the contact to a suggested name (criteria 1-5). The caller holds the contact; `mayAdd` is
 * asked only before something new is written, so a retried job is answered as done.
 */
export async function suggestTag(
  tx: Tx,
  contact: Tenant & { id: string; name: string | null },
  raw: string,
  mayAdd: () => Promise<boolean>,
): Promise<Suggested> {
  const name = raw.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (
    !name ||
    name.length > TAG_NAME_MAX ||
    CONTROL_CHARS.test(name) ||
    personal(name, contact.name)
  ) {
    return { kind: 'invalid' };
  }
  const { agencyId, companyId } = contact;
  const nameKey = tagKey(name);
  await lockSuggestions(tx, companyId);
  const all = await tx.select().from(tags).where(eq(tags.companyId, companyId));
  const [known] = await tx
    .select({
      s: tagSuggestions,
      quiet: sql<boolean>`coalesce(${tagSuggestions.dismissedAt} > ${quietSince(NAME_QUIET_DAYS)}, false)`,
    })
    .from(tagSuggestions)
    .where(and(eq(tagSuggestions.companyId, companyId), eq(tagSuggestions.nameKey, nameKey)));
  const tag = all.find((t) => tagKey(t.name) === nameKey || t.id === known?.s.tagId);
  if (tag) return { kind: 'exists', tag: { id: tag.id, name: tag.name, color: tag.color } };
  if (known?.s.status === 'dismissed' && known.quiet) return { kind: 'dismissed' };
  if (known) {
    const [linked] = await tx
      .select({ id: tagSuggestionContacts.contactId })
      .from(tagSuggestionContacts)
      .where(
        and(
          eq(tagSuggestionContacts.suggestionId, known.s.id),
          eq(tagSuggestionContacts.contactId, contact.id),
        ),
      );
    if (linked) return { kind: 'already', name: known.s.name };
  }
  const listed = known && (await isListed(tx, known.s.id));
  if (!listed && (await openNames(tx, companyId)) >= SUGGESTIONS_OPEN_MAX) return { kind: 'full' };
  if (!(await mayAdd())) return { kind: 'full' };
  const [s] = known
    ? await tx
        .update(tagSuggestions)
        // a name that comes back takes the spelling of now
        .set(listed ? { status: 'open' } : { status: 'open', dismissedAt: null, name })
        .where(eq(tagSuggestions.id, known.s.id))
        .returning()
    : await tx.insert(tagSuggestions).values({ agencyId, companyId, name, nameKey }).returning();
  if (!s) throw new Error('suggestion not stored');
  await tx
    .insert(tagSuggestionContacts)
    .values({ suggestionId: s.id, contactId: contact.id, agencyId, companyId });
  return { kind: 'added', name: s.name };
}

async function isListed(tx: Tx, id: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: tagSuggestionContacts.contactId })
    .from(tagSuggestionContacts)
    .where(eq(tagSuggestionContacts.suggestionId, id))
    .limit(1);
  return !!row;
}

/** Open names somebody still answers to; one whose contacts were all deleted does not count. */
async function openNames(tx: Tx, companyId: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(distinct ${tagSuggestions.id})::int` })
    .from(tagSuggestions)
    .innerJoin(tagSuggestionContacts, eq(tagSuggestionContacts.suggestionId, tagSuggestions.id))
    .where(and(eq(tagSuggestions.companyId, companyId), eq(tagSuggestions.status, 'open')));
  return row?.n ?? 0;
}

export interface PairTag extends TagView {
  contacts: number;
  /** Names of the flows and AI agents that use it (criterion 13). */
  flows: string[];
  agents: string[];
}

export interface TagPair {
  id: string;
  reason: AlikeReason;
  /** The one with more contacts first: the one that stays unless the admin says otherwise. */
  tags: [PairTag, PairTag];
  /** Contacts that have both. */
  both: number;
}

/** `GET /tag-suggestions` (criteria 8, 13). */
export async function listTagSuggestions(tx: Tx, actor: Actor, companyId: string) {
  assertCanManage(actor, companyId);
  const names = await tx
    .select({
      id: tagSuggestions.id,
      name: tagSuggestions.name,
      contacts: sql<number>`count(*)::int`,
    })
    .from(tagSuggestions)
    .innerJoin(tagSuggestionContacts, eq(tagSuggestionContacts.suggestionId, tagSuggestions.id))
    .where(and(eq(tagSuggestions.companyId, companyId), eq(tagSuggestions.status, 'open')))
    .groupBy(tagSuggestions.id)
    .orderBy(sql`count(*) desc`, asc(tagSuggestions.name), asc(tagSuggestions.id));
  const rows = await tx
    .select()
    .from(tagMergeSuggestions)
    .where(
      and(eq(tagMergeSuggestions.companyId, companyId), eq(tagMergeSuggestions.status, 'open')),
    )
    .orderBy(asc(tagMergeSuggestions.createdAt), asc(tagMergeSuggestions.id))
    .limit(PAIRS_LISTED);
  const ids = [...new Set(rows.flatMap((p) => [p.tagA, p.tagB]))];
  const used = ids.length
    ? await tx
        .select({
          id: tags.id,
          name: tags.name,
          color: tags.color,
          contacts: sql<number>`(select count(*)::int from contact_tags ct where ct.tag_id = tags.id)`,
          flows: sql<string[]>`array(select b.name from bot_agents b
            where b.company_id = tags.company_id and strpos(b.flow::text, tags.id::text) > 0 order by b.name)`,
          agents: sql<string[]>`array(select g.name from ai_agents g
            where g.company_id = tags.company_id and strpos(g.crm::text, tags.id::text) > 0 order by g.name)`,
        })
        .from(tags)
        .where(inArray(tags.id, ids))
    : [];
  const pairs: TagPair[] = [];
  for (const p of rows) {
    const [a, b] = [p.tagA, p.tagB].map((id) => used.find((t) => t.id === id));
    if (!a || !b) continue;
    const [n] = await tx.execute<{ n: number }>(sql`
      select count(*)::int as n from contact_tags x
      join contact_tags y on y.contact_id = x.contact_id and y.tag_id = ${b.id}::uuid
      where x.tag_id = ${a.id}::uuid
    `);
    pairs.push({
      id: p.id,
      reason: p.reason,
      tags: b.contacts > a.contacts ? [b, a] : [a, b],
      both: n?.n ?? 0,
    });
  }
  return { names, full: names.length >= SUGGESTIONS_OPEN_MAX, pairs };
}

/** An open suggestion the actor may decide; anything else does not exist for them. */
async function loadSuggestion(tx: Tx, actor: Actor, id: string): Promise<Suggestion> {
  const [s] = await tx.select().from(tagSuggestions).where(eq(tagSuggestions.id, id));
  if (!s) throw gone();
  assertCanManage(actor, s.companyId);
  if (s.status !== 'open') throw gone();
  return s;
}

/** The contacts list and the export filtered by a suggestion (criterion 8). */
export async function assertSuggestionFilter(tx: Tx, actor: Actor, id: string): Promise<void> {
  await loadSuggestion(tx, actor, id);
}

export interface TagApplied extends Tenant {
  tagId: string;
  name: string;
  /** Contacts that did not have the tag before. */
  contacts: number;
}

/** `POST /tag-suggestions/:id/apply` (criterion 9). */
export async function applyTagSuggestion(
  tx: Tx,
  actor: Actor,
  id: string,
  input: { name?: string | undefined; color?: string | undefined } = {},
): Promise<TagApplied> {
  const { agencyId, companyId } = await loadSuggestion(tx, actor, id);
  await lockTags(tx, companyId);
  const linked = () =>
    tx
      .select({ id: tagSuggestionContacts.contactId })
      .from(tagSuggestionContacts)
      .where(eq(tagSuggestionContacts.suggestionId, id));
  const ids = (await linked()).map((r) => r.id);
  const locked = ids.length
    ? await tx
        .select({ id: contacts.id })
        .from(contacts)
        .where(inArray(contacts.id, ids))
        .orderBy(asc(contacts.id))
        .for('update')
    : [];
  await lockSuggestions(tx, companyId);
  const s = await loadSuggestion(tx, actor, id);
  const held = new Set(locked.map((r) => r.id));
  const now = await linked();
  if (now.length === 0) throw gone();
  if (now.some((r) => !held.has(r.id))) throw moved();

  const name = cleanTagName(input.name ?? s.name);
  const all = await tx.select().from(tags).where(eq(tags.companyId, companyId));
  const tag =
    all.find((t) => foldName(t.name) === foldName(name)) ??
    (await createTag(tx, actor, { companyId, name, color: input.color ?? 'gray' }));
  const added: string[] = [];
  const by = { agencyId, companyId };
  for (let i = 0; i < now.length; i += 1000) {
    const rows = await tx
      .insert(contactTags)
      .values(
        now
          .slice(i, i + 1000)
          .map((r) => ({ ...by, contactId: r.id, tagId: tag.id, createdBy: actor.id })),
      )
      .onConflictDoNothing()
      .returning({ id: contactTags.contactId });
    if (rows.length === 0) continue;
    added.push(...rows.map((r) => r.id));
    await tx.insert(auditLog).values(
      rows.map((r) => ({
        ...by,
        actorUserId: actor.id,
        actorName: actor.name,
        action: 'contact.tag_add',
        targetType: 'contact',
        targetId: r.id,
        detail: { tag: tag.name },
      })),
    );
  }
  await close(tx, id, { status: 'applied', tagId: tag.id });
  await audit(tx, actor, {
    ...by,
    action: 'tag.suggestion_apply',
    targetType: 'tag',
    targetId: tag.id,
    detail: { suggested: s.name, name: tag.name, contacts: added.length },
  });
  return { ...by, tagId: tag.id, name: tag.name, contacts: added.length };
}

/** A decided name keeps no contact. */
async function close(tx: Tx, id: string, set: Partial<typeof tagSuggestions.$inferInsert>) {
  await tx.delete(tagSuggestionContacts).where(eq(tagSuggestionContacts.suggestionId, id));
  await tx.update(tagSuggestions).set(set).where(eq(tagSuggestions.id, id));
}

/** `POST /tag-suggestions/:id/dismiss` (criterion 10). */
export async function dismissTagSuggestion(tx: Tx, actor: Actor, id: string): Promise<Tenant> {
  const { agencyId, companyId } = await loadSuggestion(tx, actor, id);
  await lockSuggestions(tx, companyId);
  const s = await loadSuggestion(tx, actor, id);
  await close(tx, id, { status: 'dismissed', dismissedAt: new Date() });
  await audit(tx, actor, {
    agencyId,
    companyId,
    action: 'tag.suggestion_dismiss',
    targetType: 'tag_suggestion',
    targetId: id,
    detail: { name: s.name },
  });
  return { agencyId, companyId };
}

// ------------------------------------------------------------------ similar tags (S3)

/** Companies with tags to compare, for the daily job: ids only, active ones. */
export async function companiesWithTags(db: Db): Promise<Tenant[]> {
  const rows = await db.execute<{ agency_id: string; company_id: string }>(
    sql`select agency_id, company_id from companies_with_tags()`,
  );
  return rows.map((r) => ({ agencyId: r.agency_id, companyId: r.company_id }));
}

/** Stores the pairs that look alike now (criteria 11, 12); returns whether the list changed. */
export async function refreshSimilarTags(appDb: Db, t: Tenant): Promise<boolean> {
  const { agencyId, companyId } = t;
  return withTenant(appDb, { agencyId, companyIds: [companyId] }, async (tx) => {
    await lockSuggestions(tx, companyId);
    // held, so none is deleted while its pairs are stored
    const all = await tx
      .select({ id: tags.id, name: tags.name })
      .from(tags)
      .where(eq(tags.companyId, companyId))
      .orderBy(asc(tags.id))
      .for('key share');
    const alike = new Map<string, { tagA: string; tagB: string; reason: AlikeReason }>();
    all.forEach((a, i) => {
      for (const b of all.slice(i + 1)) {
        const reason = tagsAlike(a.name, b.name);
        if (reason) alike.set(`${a.id}${b.id}`, { tagA: a.id, tagB: b.id, reason });
      }
    });
    const stored = await tx
      .select({
        p: tagMergeSuggestions,
        quiet: sql<boolean>`coalesce(${tagMergeSuggestions.dismissedAt} > ${quietSince(PAIR_QUIET_DAYS)}, false)`,
      })
      .from(tagMergeSuggestions)
      .where(eq(tagMergeSuggestions.companyId, companyId));
    const key = (p: { tagA: string; tagB: string }) => `${p.tagA}${p.tagB}`;
    const stale = stored.filter((r) => !alike.has(key(r.p))).map((r) => r.p.id);
    const again = stored
      .filter((r) => alike.has(key(r.p)) && r.p.status === 'dismissed' && !r.quiet)
      .map((r) => r.p.id);
    const known = new Set(stored.map((r) => key(r.p)));
    const fresh = [...alike.values()].filter((p) => !known.has(key(p)));
    if (stale.length) {
      await tx.delete(tagMergeSuggestions).where(inArray(tagMergeSuggestions.id, stale));
    }
    if (again.length) {
      await tx
        .update(tagMergeSuggestions)
        .set({ status: 'open', dismissedAt: null })
        .where(inArray(tagMergeSuggestions.id, again));
    }
    if (fresh.length) {
      await tx
        .insert(tagMergeSuggestions)
        .values(fresh.map((p) => ({ ...p, agencyId, companyId })));
    }
    return stale.length + again.length + fresh.length > 0;
  });
}

async function loadPair(tx: Tx, actor: Actor, id: string) {
  const [p] = await tx.select().from(tagMergeSuggestions).where(eq(tagMergeSuggestions.id, id));
  if (!p) throw gone();
  assertCanManage(actor, p.companyId);
  if (p.status !== 'open') throw gone();
  return p;
}

/** `POST /tag-merges/:id/dismiss` (criterion 12). */
export async function dismissTagPair(tx: Tx, actor: Actor, id: string): Promise<Tenant> {
  const { agencyId, companyId } = await loadPair(tx, actor, id);
  await lockSuggestions(tx, companyId);
  const p = await loadPair(tx, actor, id);
  await tx
    .update(tagMergeSuggestions)
    .set({ status: 'dismissed', dismissedAt: new Date() })
    .where(eq(tagMergeSuggestions.id, id));
  const names = await tx
    .select({ name: tags.name })
    .from(tags)
    .where(inArray(tags.id, [p.tagA, p.tagB]))
    .orderBy(asc(tags.name));
  await audit(tx, actor, {
    agencyId,
    companyId,
    action: 'tag.keep_apart',
    targetType: 'tag',
    targetId: p.tagA,
    detail: { names: names.map((n) => n.name) },
  });
  return { agencyId, companyId };
}

/** `value` with one id in the place of another; a list that ends with it twice keeps one. */
export function repointId<T>(value: T, from: string, to: string): T {
  const walk = (v: unknown): unknown => {
    if (v === from) return to;
    if (Array.isArray(v)) {
      const next = v.map(walk);
      return v.includes(from) ? next.filter((x, i) => x !== to || next.indexOf(to) === i) : next;
    }
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    }
    return v;
  };
  return walk(value) as T;
}

/**
 * A run's state after a join: ids, and the tag's name in a write that waits for a simulated reply,
 * because the AI's tools name tags (criterion 13).
 */
function repointState(state: unknown, from: TagView, to: TagView): unknown {
  const next = repointId(state, from.id, to.id) as {
    pending?: { crm?: { tool: string; args: Record<string, string> }[] };
  };
  for (const d of next.pending?.crm ?? []) {
    const tool = currentToolId(d.tool);
    if (tool !== 'add_tag' && tool !== 'remove_tag') continue;
    // the write keeps the names it was stored with: the worker that stored it may be the one to do it
    if (foldName(currentArgs(d.args).tag ?? '') !== foldName(from.name)) continue;
    d.args[Object.hasOwn(d.args, 'tag') ? 'tag' : 'etiqueta'] = to.name;
  }
  return next;
}

/**
 * The tag a name went to when its own was joined while an AI turn was running (criterion 13): the
 * turn still names the old one. Only a tag the agent picks now.
 */
export async function joinedTag(tx: Tx, companyId: string, agentName: string, name: string) {
  const [row] = await tx
    .select({ tag: tags })
    .from(tagSuggestions)
    .innerJoin(tags, eq(tags.id, tagSuggestions.tagId))
    .innerJoin(
      aiAgents,
      and(
        eq(aiAgents.companyId, companyId),
        eq(aiAgents.name, agentName),
        sql`${aiAgents.crm} -> 'tags' ? ${tags.id}::text`,
      ),
    )
    .where(and(eq(tagSuggestions.companyId, companyId), eq(tagSuggestions.nameKey, tagKey(name))));
  return row?.tag;
}

/**
 * `POST /tag-merges/:id/apply` (criterion 13). Everything that points at the tag that goes is
 * locked first, in the order of the builder and of the AI's turn: builder copies, company, AI
 * agents, flows, conversations, runs, `tags:` lock, contacts, suggestions lock, tags. Then it is
 * read again: what appeared in between answers 409. `updated_at` of flows and agents stays, so the
 * builder can still undo.
 */
export async function mergeTags(
  tx: Tx,
  actor: Actor,
  pairId: string,
  keepId: string,
): Promise<TagApplied> {
  const pair = await loadPair(tx, actor, pairId);
  const { agencyId, companyId } = pair;
  if (keepId !== pair.tagA && keepId !== pair.tagB) throw new InboxError(400, 'invalid_request');
  const otherId = keepId === pair.tagA ? pair.tagB : pair.tagA;
  const names = (col: unknown) => sql`strpos(${col}::text, ${otherId}) > 0`;
  const copiesOf = and(eq(botBuilderApplies.companyId, companyId), names(botBuilderApplies.items));
  const agentsOf = and(eq(aiAgents.companyId, companyId), names(aiAgents.crm));
  const flowsOf = and(eq(botAgents.companyId, companyId), names(botAgents.flow));
  const runsOf = and(
    eq(botRuns.companyId, companyId),
    isNull(botRuns.endedAt),
    names(botRuns.state),
  );
  const holdersOf = eq(contactTags.tagId, otherId);

  const copies = await tx
    .select()
    .from(botBuilderApplies)
    .where(copiesOf)
    .orderBy(asc(botBuilderApplies.id))
    .for('update');
  await tx
    .select({ id: companies.id })
    .from(companies)
    .where(eq(companies.id, companyId))
    .for('no key update');
  const agents = await tx
    .select()
    .from(aiAgents)
    .where(agentsOf)
    .orderBy(asc(aiAgents.id))
    .for('update');
  const flows = await tx
    .select()
    .from(botAgents)
    .where(flowsOf)
    .orderBy(asc(botAgents.id))
    .for('no key update');
  const talks = (await tx.select({ id: botRuns.conversationId }).from(botRuns).where(runsOf)).map(
    (r) => r.id,
  );
  if (talks.length) {
    await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(inArray(conversations.id, talks))
      .orderBy(asc(conversations.id))
      .for('update');
  }
  const runs = talks.length
    ? await tx
        .select()
        .from(botRuns)
        .where(and(runsOf, inArray(botRuns.conversationId, talks)))
        .orderBy(asc(botRuns.id))
        .for('update')
    : [];
  await lockTags(tx, companyId);
  const holders = (
    await tx.select({ id: contactTags.contactId }).from(contactTags).where(holdersOf)
  ).map((r) => r.id);
  if (holders.length) {
    await tx
      .select({ id: contacts.id })
      .from(contacts)
      .where(inArray(contacts.id, holders))
      .orderBy(asc(contacts.id))
      .for('key share');
  }
  await lockSuggestions(tx, companyId);
  const both = await tx
    .select()
    .from(tags)
    .where(inArray(tags.id, [keepId, otherId]))
    .orderBy(asc(tags.id))
    .for('update');
  const keep = both.find((t) => t.id === keepId);
  const other = both.find((t) => t.id === otherId);
  if (!keep || !other) throw gone();
  await loadPair(tx, actor, pairId);

  const only = (rows: { id: string }[], had: string[]) => {
    const held = new Set(had);
    if (rows.some((r) => !held.has(r.id))) throw moved();
  };
  const idsOf = (rows: { id: string }[]) => rows.map((r) => r.id);
  only(await tx.select({ id: contactTags.contactId }).from(contactTags).where(holdersOf), holders);
  only(await tx.select({ id: aiAgents.id }).from(aiAgents).where(agentsOf), idsOf(agents));
  only(await tx.select({ id: botAgents.id }).from(botAgents).where(flowsOf), idsOf(flows));
  only(await tx.select({ id: botRuns.id }).from(botRuns).where(runsOf), idsOf(runs));
  only(
    await tx.select({ id: botBuilderApplies.id }).from(botBuilderApplies).where(copiesOf),
    idsOf(copies),
  );

  const gained = await tx.execute<{ id: string }>(sql`
    insert into contact_tags (contact_id, tag_id, agency_id, company_id, created_by, created_at)
    select contact_id, ${keepId}::uuid, agency_id, company_id, created_by, created_at
    from contact_tags where tag_id = ${otherId}::uuid
    on conflict do nothing
    returning contact_id as id
  `);
  for (const c of copies) {
    await tx
      .update(botBuilderApplies)
      .set({ items: repointId(c.items, otherId, keepId) })
      .where(eq(botBuilderApplies.id, c.id));
  }
  for (const a of agents) {
    await tx
      .update(aiAgents)
      .set({ crm: repointId(a.crm, otherId, keepId) })
      .where(eq(aiAgents.id, a.id));
  }
  for (const f of flows) {
    await tx
      .update(botAgents)
      .set({ flow: repointId(f.flow, otherId, keepId) })
      .where(eq(botAgents.id, f.id));
  }
  for (const r of runs) {
    await tx
      .update(botRuns)
      .set({ state: repointState(r.state, other, keep) })
      .where(eq(botRuns.id, r.id));
  }
  // the AI must not suggest the name that just went (criterion 5)
  await tx.update(tagSuggestions).set({ tagId: keepId }).where(eq(tagSuggestions.tagId, otherId));
  await tx
    .insert(tagSuggestions)
    .values({
      agencyId,
      companyId,
      name: other.name,
      nameKey: tagKey(other.name),
      status: 'applied',
      tagId: keepId,
    })
    .onConflictDoUpdate({
      target: [tagSuggestions.companyId, tagSuggestions.nameKey],
      set: { status: 'applied', tagId: keepId, dismissedAt: null },
      setWhere: or(ne(tagSuggestions.status, 'applied'), isNull(tagSuggestions.tagId)),
    });
  // it may have been suggested too, and the tag created by hand: a decided name keeps no contact
  await tx.delete(tagSuggestionContacts).where(
    inArray(
      tagSuggestionContacts.suggestionId,
      tx
        .select({ id: tagSuggestions.id })
        .from(tagSuggestions)
        .where(
          and(
            eq(tagSuggestions.companyId, companyId),
            eq(tagSuggestions.nameKey, tagKey(other.name)),
            eq(tagSuggestions.status, 'applied'),
          ),
        ),
    ),
  );
  // its pairs go with it; those of the tag that stays are looked at again by the next sweep
  await tx
    .delete(tagMergeSuggestions)
    .where(or(eq(tagMergeSuggestions.tagA, otherId), eq(tagMergeSuggestions.tagB, otherId)));
  await tx.delete(tags).where(eq(tags.id, otherId));
  await audit(tx, actor, {
    agencyId,
    companyId,
    action: 'tag.merge',
    targetType: 'tag',
    targetId: keepId,
    detail: { name: keep.name, other: other.name, contacts: gained.length },
  });
  return { agencyId, companyId, tagId: keepId, name: keep.name, contacts: gained.length };
}
