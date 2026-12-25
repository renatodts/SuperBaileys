import { setImmediate as breathe } from 'node:timers/promises';
import { and, eq, isNotNull } from 'drizzle-orm';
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

/** Compared before the others get a turn: a full base has some 10,000 passages. */
const SLICE = 1000;

/** The passages closest to a vector, best first; only those of the same space. */
export async function byMeaning(
  tx: Tx,
  workspaceId: string,
  space: string,
  vector: Buffer,
  limit: number,
): Promise<string[]> {
  const rows = await tx
    .select({ id: kbChunks.id, embedding: kbChunks.embedding })
    .from(kbChunks)
    .where(
      and(
        eq(kbChunks.workspaceId, workspaceId),
        eq(kbChunks.embeddingSpace, space),
        isNotNull(kbChunks.embedding),
      ),
    );
  const scored: { id: string; score: number }[] = [];
  for (let i = 0; i < rows.length; i++) {
    if (i > 0 && i % SLICE === 0) await breathe();
    const r = rows[i];
    if (!r?.embedding) continue;
    const score = similarity(vector, r.embedding);
    if (score > -1) scored.push({ id: r.id, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, limit)
    .map((r) => r.id);
}
