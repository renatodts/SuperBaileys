import { and, asc, count, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { type AuditActor, audit } from './accounts.js';
import type { AiActor } from './ai.js';
import { readHidden } from './ai-mcp.js';
import type { Tx } from './client.js';
import { CONTROL_CHARS } from './contacts.js';
import { InboxError } from './inbox.js';
import { agencyAiHidden, aiAgentSkills, aiGlobalSkills, aiSkills, companies } from './schema.js';

// Skills of AI agents (18-ai-tools S3, criteria 20-25): a company's library, written by its admins
// and masters, and the instance's global skills, written by the super-admin through the owner pool.

export const SKILL_NAME_MAX = 60;
export const SKILL_WHEN_MAX = 300;
export const SKILL_CONTENT_MAX = 20_000;
export const SKILLS_PER_COMPANY = 100;

export interface SkillInput {
  name: string;
  when: string;
  content: string;
}

export interface SkillItem {
  id: string;
  name: string;
  when: string;
  size: number;
  agents: number;
}

export interface SkillDetail extends SkillItem {
  content: string;
  updatedAt: string;
}

function requireAdminOf(a: AiActor, companyId: string): void {
  const role = a.roleIn(companyId);
  if (!role) throw new InboxError(404, 'not_found');
  if (role !== 'admin') throw new InboxError(403, 'forbidden');
}

const bad = () => new InboxError(400, 'invalid_skill');

function oneLine(raw: unknown, max: number): string {
  if (typeof raw !== 'string') throw bad();
  const v = raw.trim().replace(/\s+/g, ' ');
  if (v.length < 1 || v.length > max || CONTROL_CHARS.test(v)) throw bad();
  return v;
}

function body(raw: unknown): string {
  if (typeof raw !== 'string') throw bad();
  const v = raw.replace(/\r\n/g, '\n').trim();
  if (v.length < 1 || v.length > SKILL_CONTENT_MAX || CONTROL_CHARS.test(v)) throw bad();
  return v;
}

/** A skill as stored (criterion 21): name 1-60, "When to use" 1-300, content 1-20,000. */
export function cleanSkill(input: SkillInput): SkillInput {
  return {
    name: oneLine(input.name, SKILL_NAME_MAX),
    when: oneLine(input.when, SKILL_WHEN_MAX),
    content: body(input.content),
  };
}

function cleanPatch(p: Partial<SkillInput>): Partial<SkillInput> {
  const out: Partial<SkillInput> = {};
  if (p.name !== undefined) out.name = oneLine(p.name, SKILL_NAME_MAX);
  if (p.when !== undefined) out.when = oneLine(p.when, SKILL_WHEN_MAX);
  if (p.content !== undefined) out.content = body(p.content);
  return out;
}

const fold = (s: string) => s.toLocaleLowerCase('pt-BR');

async function companyAgentCounts(tx: Tx, ids: string[]) {
  if (ids.length === 0) return new Map<string, number>();
  const rows = await tx
    .select({ id: aiAgentSkills.skillId, n: count() })
    .from(aiAgentSkills)
    .where(inArray(aiAgentSkills.skillId, ids))
    .groupBy(aiAgentSkills.skillId);
  return new Map(rows.map((r) => [r.id as string, Number(r.n)]));
}

async function globalAgentCounts(tx: Tx, ids: string[]) {
  if (ids.length === 0) return new Map<string, number>();
  const rows = await tx
    .select({ id: aiAgentSkills.globalSkillId, n: count() })
    .from(aiAgentSkills)
    .where(and(isNotNull(aiAgentSkills.globalSkillId), inArray(aiAgentSkills.globalSkillId, ids)))
    .groupBy(aiAgentSkills.globalSkillId);
  return new Map(rows.map((r) => [r.id as string, Number(r.n)]));
}

type SkillRow = { id: string; name: string; when: string; content: string; updatedAt: Date };

const itemOf = (r: SkillRow, agents: number): SkillItem => ({
  id: r.id,
  name: r.name,
  when: r.when,
  size: r.content.length,
  agents,
});

const detailOf = (r: SkillRow, agents: number): SkillDetail => ({
  ...itemOf(r, agents),
  content: r.content,
  updatedAt: r.updatedAt.toISOString(),
});

// ------------------------------------------------------------------ company skills (20-23)

/**
 * `GET /ai-skills` (criterion 20): the company's skills with how many of its agents ticked each,
 * and the global skills (read only; `agents` counts this company's agents).
 */
export async function listSkills(
  tx: Tx,
  a: AiActor,
  companyId: string,
): Promise<{
  skills: SkillItem[];
  global: (Omit<SkillItem, 'agents'> & { hidden?: boolean })[];
  canHide: boolean;
}> {
  requireAdminOf(a, companyId);
  const rows = await tx
    .select()
    .from(aiSkills)
    .where(eq(aiSkills.companyId, companyId))
    .orderBy(asc(aiSkills.name), asc(aiSkills.id));
  const counts = await companyAgentCounts(
    tx,
    rows.map((r) => r.id),
  );
  const glob = await tx
    .select()
    .from(aiGlobalSkills)
    .orderBy(asc(aiGlobalSkills.name), asc(aiGlobalSkills.id));
  // 35-mcp-servers criteria 25, 27: masters see what the agency hid, others do not see it
  const hidden = (await readHidden(tx, a.agencyId)).skill;
  return {
    skills: rows.map((r) => itemOf(r, counts.get(r.id) ?? 0)),
    global: glob
      .filter((r) => a.isMaster || !hidden.has(r.id))
      .map((r) => ({
        id: r.id,
        name: r.name,
        when: r.when,
        size: r.content.length,
        ...(a.isMaster ? { hidden: hidden.has(r.id) } : {}),
      })),
    canHide: a.isMaster,
  };
}

async function skillRow(tx: Tx, a: AiActor, id: string, lock = false) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new InboxError(404, 'not_found');
  const q = tx.select().from(aiSkills).where(eq(aiSkills.id, id));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw new InboxError(404, 'not_found');
  requireAdminOf(a, row.companyId);
  return row;
}

async function companyNameTaken(tx: Tx, companyId: string, name: string, except?: string) {
  const rows = await tx
    .select({ id: aiSkills.id })
    .from(aiSkills)
    .where(and(eq(aiSkills.companyId, companyId), sql`lower(${aiSkills.name}) = ${fold(name)}`));
  return rows.some((r) => r.id !== except);
}

/** `POST /ai-skills` (criterion 21): 409 `name_taken` (case ignored), 100 per company. */
export async function createSkill(
  tx: Tx,
  a: AiActor,
  input: SkillInput & { companyId: string },
): Promise<{ id: string }> {
  requireAdminOf(a, input.companyId);
  const s = cleanSkill(input);
  const [co] = await tx
    .select({ id: companies.id, agencyId: companies.agencyId })
    .from(companies)
    .where(eq(companies.id, input.companyId))
    .for('update');
  if (!co) throw new InboxError(404, 'not_found');
  const [{ n } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(aiSkills)
    .where(eq(aiSkills.companyId, co.id));
  if (Number(n) >= SKILLS_PER_COMPANY) throw new InboxError(409, 'limit_reached');
  if (await companyNameTaken(tx, co.id, s.name)) throw new InboxError(409, 'name_taken');
  const [row] = await tx
    .insert(aiSkills)
    .values({ agencyId: co.agencyId, companyId: co.id, ...s })
    .returning({ id: aiSkills.id });
  if (!row) throw new Error('skill not stored');
  await audit(tx, a, {
    agencyId: co.agencyId,
    companyId: co.id,
    action: 'ai_skill.create',
    targetType: 'ai_skill',
    targetId: row.id,
    detail: { name: s.name },
  });
  return row;
}

export async function getSkill(tx: Tx, a: AiActor, id: string): Promise<SkillDetail> {
  const row = await skillRow(tx, a, id);
  const counts = await companyAgentCounts(tx, [row.id]);
  return detailOf(row, counts.get(row.id) ?? 0);
}

export async function updateSkill(
  tx: Tx,
  a: AiActor,
  id: string,
  patch: Partial<SkillInput>,
): Promise<SkillDetail> {
  const row = await skillRow(tx, a, id, true);
  const p = cleanPatch(patch);
  if (p.name && p.name !== row.name && (await companyNameTaken(tx, row.companyId, p.name, id))) {
    throw new InboxError(409, 'name_taken');
  }
  const changed = (Object.keys(p) as (keyof SkillInput)[]).filter((k) => p[k] !== row[k]);
  if (changed.length > 0) {
    await tx
      .update(aiSkills)
      .set({ ...p, updatedAt: new Date() })
      .where(eq(aiSkills.id, id));
    await audit(tx, a, {
      agencyId: row.agencyId,
      companyId: row.companyId,
      action: 'ai_skill.update',
      targetType: 'ai_skill',
      targetId: id,
      detail: { name: p.name ?? row.name, changed },
    });
  }
  return getSkill(tx, a, id);
}

/** `DELETE /ai-skills/:id` (criterion 22): the links go with it (FK cascade). */
export async function deleteSkill(tx: Tx, a: AiActor, id: string): Promise<void> {
  const row = await skillRow(tx, a, id, true);
  await tx.delete(aiSkills).where(eq(aiSkills.id, id));
  await audit(tx, a, {
    agencyId: row.agencyId,
    companyId: row.companyId,
    action: 'ai_skill.delete',
    targetType: 'ai_skill',
    targetId: id,
    detail: { name: row.name },
  });
}

// ------------------------------------------------------------------ global skills (25, 28)
// Called by the super-admin's routes inside `withSystem` (the runtime role may only read them).

export type InstanceActor = AuditActor;

export async function listGlobalSkills(tx: Tx): Promise<SkillItem[]> {
  const rows = await tx
    .select()
    .from(aiGlobalSkills)
    .orderBy(asc(aiGlobalSkills.name), asc(aiGlobalSkills.id));
  const counts = await globalAgentCounts(
    tx,
    rows.map((r) => r.id),
  );
  return rows.map((r) => itemOf(r, counts.get(r.id) ?? 0));
}

async function globalRow(tx: Tx, id: string, lock = false) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new InboxError(404, 'not_found');
  const q = tx.select().from(aiGlobalSkills).where(eq(aiGlobalSkills.id, id));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw new InboxError(404, 'not_found');
  return row;
}

async function globalNameTaken(tx: Tx, name: string, except?: string) {
  const rows = await tx
    .select({ id: aiGlobalSkills.id })
    .from(aiGlobalSkills)
    .where(sql`lower(${aiGlobalSkills.name}) = ${fold(name)}`);
  return rows.some((r) => r.id !== except);
}

export async function createGlobalSkill(
  tx: Tx,
  a: InstanceActor,
  input: SkillInput,
): Promise<{ id: string }> {
  const s = cleanSkill(input);
  // one writer at a time keeps the name check honest
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('ai_global_skills'))`);
  const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(aiGlobalSkills);
  if (Number(n) >= SKILLS_PER_COMPANY) throw new InboxError(409, 'limit_reached');
  if (await globalNameTaken(tx, s.name)) throw new InboxError(409, 'name_taken');
  const [row] = await tx.insert(aiGlobalSkills).values(s).returning({ id: aiGlobalSkills.id });
  if (!row) throw new Error('global skill not stored');
  await audit(tx, a, {
    agencyId: null,
    action: 'ai_global_skill.create',
    targetType: 'ai_global_skill',
    targetId: row.id,
    detail: { name: s.name },
  });
  return row;
}

export async function getGlobalSkill(tx: Tx, id: string): Promise<SkillDetail> {
  const row = await globalRow(tx, id);
  const counts = await globalAgentCounts(tx, [row.id]);
  return detailOf(row, counts.get(row.id) ?? 0);
}

export async function updateGlobalSkill(
  tx: Tx,
  a: InstanceActor,
  id: string,
  patch: Partial<SkillInput>,
): Promise<SkillDetail> {
  const row = await globalRow(tx, id, true);
  const p = cleanPatch(patch);
  if (p.name && p.name !== row.name && (await globalNameTaken(tx, p.name, id))) {
    throw new InboxError(409, 'name_taken');
  }
  const changed = (Object.keys(p) as (keyof SkillInput)[]).filter((k) => p[k] !== row[k]);
  if (changed.length > 0) {
    await tx
      .update(aiGlobalSkills)
      .set({ ...p, updatedAt: new Date() })
      .where(eq(aiGlobalSkills.id, id));
    await audit(tx, a, {
      agencyId: null,
      action: 'ai_global_skill.update',
      targetType: 'ai_global_skill',
      targetId: id,
      detail: { name: p.name ?? row.name, changed },
    });
  }
  return getGlobalSkill(tx, id);
}

/** Criterion 25: leaves every agent of every agency (FK cascade). */
export async function deleteGlobalSkill(tx: Tx, a: InstanceActor, id: string): Promise<void> {
  const row = await globalRow(tx, id, true);
  await tx.delete(aiGlobalSkills).where(eq(aiGlobalSkills.id, id));
  // an agency's hide of it would make every later hide change invalid (35-mcp-servers review 3)
  await tx
    .delete(agencyAiHidden)
    .where(and(eq(agencyAiHidden.kind, 'skill'), eq(agencyAiHidden.ref, id)));
  await audit(tx, a, {
    agencyId: null,
    action: 'ai_global_skill.delete',
    targetType: 'ai_global_skill',
    targetId: id,
    detail: { name: row.name },
  });
}
