import { type SQL, type SQLWrapper, sql } from 'drizzle-orm';
import { messages } from './schema.js';

// 67-automatic-replies, AD-086: a greeting or away message the WhatsApp Business app sent by
// itself. It is a message of the phone nobody typed: no rule may read it as a person's answer.

export const isAutomatic = (payload: unknown): boolean =>
  (payload as { automatic?: boolean } | null)?.automatic === true;

/** SQL twin of `!isAutomatic`; raw queries pass their alias's column (``sql`m.payload` ``). */
export const notAutomatic = (payload: SQLWrapper = messages.payload): SQL =>
  sql`${payload}->>'automatic' is distinct from 'true'`;
