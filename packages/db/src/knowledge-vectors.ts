import { sql } from 'drizzle-orm';
import type { Tx } from './client.js';
import { kbChunks } from './schema.js';

// The vectors of the knowledge base (132-knowledge-by-meaning, AD-152): kept as one signed byte for each
// number, which finds the same passages as whole ones, and compared here, with no extension in Postgres.

/** A provider's vector as it is kept. */
export function packVector(v: readonly number[]): Buffer {
  let max = 0;
  for (const n of v) max = Math.max(max, Math.abs(n));
  const scale = max > 0 ? 127 / max : 0;
  return Buffer.from(Int8Array.from(v, (n) => Math.round(n * scale)).buffer);
}

const bytesOf = (b: Buffer) => new Int8Array(b.buffer, b.byteOffset, b.byteLength);

/** The cosine of two kept vectors; -1 when they are not of the same size. */
export function similarity(a: Buffer, b: Buffer): number {
  if (a.byteLength !== b.byteLength) return -1;
  const x = bytesOf(a);
  const y = bytesOf(b);
  let dot = 0;
  let xx = 0;
  let yy = 0;
  for (let i = 0; i < x.length; i++) {
    const p = x[i] as number;
    const q = y[i] as number;
    dot += p * q;
    xx += p * p;
    yy += q * q;
  }
  return xx && yy ? dot / Math.sqrt(xx * yy) : -1;
}

/** Read and compared at a time, so a full base, some 10,000 passages, never sits whole in memory. */
const SLICE = 1000;

/** The passages closest to a vector, best first; only those of the same space. */
export async function byMeaning(
  tx: Tx,
  workspaceId: string,
  space: string,
  vector: Buffer,
  limit: number,
): Promise<string[]> {
  let best: { id: string; score: number }[] = [];
  await tx.execute(sql`declare kb_vectors no scroll cursor for
    select ${kbChunks.id} as id, ${kbChunks.embedding} as embedding from ${kbChunks}
    where ${kbChunks.workspaceId} = ${workspaceId} and ${kbChunks.embeddingSpace} = ${space}
      and ${kbChunks.embedding} is not null`);
  for (;;) {
    const rows = await tx.execute<{ id: string; embedding: Buffer }>(
      sql.raw(`fetch ${SLICE} from kb_vectors`),
    );
    const scored = rows
      .map((r) => ({ id: r.id, score: similarity(vector, r.embedding) }))
      .filter((r) => r.score > -1);
    best = [...best, ...scored]
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
      .slice(0, limit);
    if (rows.length < SLICE) break;
  }
  await tx.execute(sql`close kb_vectors`);
  return best.map((r) => r.id);
}
