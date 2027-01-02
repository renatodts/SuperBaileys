// The welcome, the tour and the first steps of the panel (95-ux-review S3, AD-117): what one person
// already saw, and what the workspaces they manage already have.
import { eq, sql } from 'drizzle-orm';
import type { Db, Tx } from './client.js';
import { users } from './schema.js';

/** `star` is the invitation to star the project on GitHub (135-powered-by). */
export const ONBOARDING_KEYS = ['tour', 'steps', 'star'] as const;
export type OnboardingKey = (typeof ONBOARDING_KEYS)[number];
/** The moment each one was finished or dismissed; absent, the person did not see it yet. */
export type Onboarding = Partial<Record<OnboardingKey, string>>;

export async function getOnboarding(db: Db | Tx, userId: string): Promise<Onboarding> {
  const [u] = await db
    .select({ onboarding: users.onboarding })
    .from(users)
    .where(eq(users.id, userId));
  return u?.onboarding ?? {};
}

/** One key at a time, merged in the database: two tabs that end different things keep both. */
export async function endOnboarding(
  db: Db | Tx,
  userId: string,
  key: OnboardingKey,
  now = new Date(),
): Promise<void> {
  const ended = JSON.stringify({ [key]: now.toISOString() });
  await db
    .update(users)
    .set({ onboarding: sql`${users.onboarding} || ${ended}::jsonb`, updatedAt: now })
    .where(eq(users.id, userId));
}

export interface FirstSteps {
  number: boolean;
  team: boolean;
  quickReply: boolean;
  flow: boolean;
  conversation: boolean;
}

/**
 * What the workspaces already have. Each answer stays true: a conversation resolved is still one that a
 * person took.
 */
export async function firstSteps(
  tx: Tx,
  userId: string,
  workspaceIds: readonly string[],
): Promise<FirstSteps> {
  const none = { number: false, team: false, quickReply: false, flow: false, conversation: false };
  if (workspaceIds.length === 0) return none;
  const ids = sql`(${sql.join(
    workspaceIds.map((c) => sql`${c}::uuid`),
    sql`, `,
  )})`;
  const me = sql`${userId}::uuid`;
  const rows = await tx.execute<Record<keyof FirstSteps, boolean>>(sql`
    select
      exists (select 1 from wa_numbers
        where workspace_id in ${ids} and phone is not null and removing_at is null) as "number",
      exists (select 1 from workspace_members where workspace_id in ${ids} and user_id <> ${me})
        or exists (
          select 1 from invitations
          where workspace_id in ${ids}
            and revoked_at is null and accepted_user_id is distinct from ${me}
        ) as "team",
      exists (select 1 from quick_replies where workspace_id in ${ids}) as "quickReply",
      exists (select 1 from bot_agents where workspace_id in ${ids}) as "flow",
      exists (
        select 1 from messages
        where author_user_id is not null and workspace_id in ${ids}
          and (direction = 'out' or (kind = 'event' and payload->>'event' = 'take'))
      ) as "conversation"`);
  return rows[0] ?? none;
}
