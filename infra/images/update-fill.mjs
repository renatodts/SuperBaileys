// Puts one row in every table of the old install that the seed left empty (AD-147), so that an update cannot lose a
// table unnoticed. Started by update.mjs with tsx, in the folder `e2e` of a checkout of the old version, while the
// services are stopped. The rows are made from the database itself: its foreign keys, and the values that its checks
// and the schema name. They mean nothing, they are there to be found again. Prints as one JSON line the tables that
// stay empty, each with the last refusal of the database.
// Env: DATABASE_OWNER_URL, KNOWN (what update-seed.mjs printed).
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const postgres = createRequire(join(process.cwd(), '../packages/db/package.json'))('postgres');
const { tables, searchPath } = JSON.parse(process.env.KNOWN);
const sql = postgres(process.env.DATABASE_OWNER_URL, {
  max: 1,
  onnotice: () => {},
  ...(searchPath && { connection: { search_path: searchPath } }),
});
const TRIES = 200;
const DAY = 86_400_000;
const TEXT = 'update_test';
// the same choices in every run
let state = 7;
const random = () => {
  state = (state * 48_271) % 2_147_483_647;
  return state / 2_147_483_647;
};
const pick = (list) => list[Math.floor(random() * list.length)];

const columnsOf = (table) => sql`
  select attname::text as name, format_type(atttypid, null) as type, attnotnull as required
  from pg_attribute
  where attrelid = to_regclass(${table}) and attnum > 0 and not attisdropped
    and (not atthasdef or (atttypid = 'timestamptz'::regtype and attgenerated = ''))`;
const keysOf = (table) => sql`
  select confrelid::regclass::text as target,
    (select array_agg(attname::text order by i) from unnest(conkey) with ordinality k(n, i)
      join pg_attribute on attrelid = conrelid and attnum = n) as columns,
    (select array_agg(attname::text order by i) from unnest(confkey) with ordinality k(n, i)
      join pg_attribute on attrelid = confrelid and attnum = n) as targets
  from pg_constraint where conrelid = to_regclass(${table}) and contype = 'f'
  order by cardinality(conkey) desc, conname`;
const checksOf = async (table) =>
  (
    await sql`select pg_get_constraintdef(oid) as text from pg_constraint
      where conrelid = to_regclass(${table}) and contype = 'c' order by conname`
  ).map((c) => c.text);

function madeUp(type, words) {
  if (words.length > 0) return pick(words);
  // later than the test, so nothing is due or expires while it runs
  if (type.startsWith('timestamp')) return new Date(Date.now() + DAY);
  if (type === 'date') return pick(['2030-01-31', '2030-02-28']);
  if (type === 'uuid') return randomUUID();
  if (type === 'boolean') return pick([false, true]);
  if (/int|numeric|double|real/.test(type)) return pick([1, 2, TEXT.length]);
  if (type.startsWith('json')) return sql.json(pick([{}, []]));
  if (type === 'bytea') return Buffer.alloc(32, 1);
  if (type.endsWith('[]')) return [];
  return pick([TEXT, 'ab'.repeat(32), 'https://update.test/']);
}

/** Gives the columns of a foreign key the values of a row that exists, one of the workspace where there is a choice. */
async function refer(tx, key, row, known, required) {
  const about = key.columns.flatMap((c, i) => {
    const value = row[c] ?? known[c];
    return value ? [[key.targets[i], value]] : [];
  });
  const where = about.map(([c], i) => `"${c}" = $${i + 1}`).join(' and ') || 'true';
  const rows = await tx.unsafe(
    `select ${key.targets.map((t) => `"${t}"`)} from ${key.target} where ${where} order by 1 limit 20`,
    about.map(([, value]) => value),
  );
  const found = pick(rows);
  if (!found && key.columns.some((c) => required.has(c)))
    throw new Error(`there is no row of ${key.target}`);
  key.columns.forEach((c, i) => {
    if (found) row[c] = found[key.targets[i]];
    else if (!required.has(c)) row[c] = null;
  });
}

/** Adds one row that the database takes. Returns its last refusal, or null. */
async function fill(table, known) {
  const columns = await columnsOf(table);
  const keys = await keysOf(table);
  const checks = await checksOf(table);
  const required = new Set(columns.filter((c) => c.required).map((c) => c.name));
  const wordsOf = (c) =>
    tables[table].words[c.name] ??
    checks
      .filter((text) => c.type === 'text' && new RegExp(`\\b${c.name}\\b`).test(text))
      .flatMap((text) => [...text.matchAll(/'([^'^]+)'::text/g)].map((m) => m[1]));
  let refusal;
  for (let i = 0; i < TRIES; i += 1) {
    // all the columns at first, then fewer and fewer of those that may stay empty
    const wanted = columns.filter((c) => c.required || random() >= i / TRIES);
    try {
      await sql.begin(async (tx) => {
        const row = {};
        for (const key of keys) {
          if (key.columns.some((c) => wanted.some((w) => w.name === c)))
            await refer(tx, key, row, known, required);
        }
        for (const c of wanted) if (!(c.name in row)) row[c.name] = madeUp(c.type, wordsOf(c));
        await tx`insert into ${tx(table)} ${tx(row)}`;
      });
      return null;
    } catch (err) {
      refusal = err.message;
    }
  }
  return refusal;
}

try {
  // whose the first number is: the rows go to the same workspace
  const [number] = await sql`select * from wa_numbers order by id limit 1`;
  const known = Object.fromEntries(Object.entries(number).filter(([c]) => c.endsWith('_id')));
  let empty = [];
  for (const table of Object.keys(tables)) {
    const rows = await sql`select 1 from ${sql(table)} limit 1`;
    if (rows.length === 0) empty.push([table, '']);
  }
  // a passage is of its document: the worker splits again what older rules split, and must find the same (AD-152)
  if (empty.some(([table]) => table === 'kb_documents')) {
    const insert = async (table, row) => {
      const names = new Set((await columnsOf(table)).map((c) => c.name));
      const of = Object.entries(known).filter(([c]) => names.has(c));
      const [added] =
        await sql`insert into ${sql(table)} ${sql({ ...Object.fromEntries(of), ...row })} returning id`;
      return added.id;
    };
    const document = await insert('kb_documents', {
      title: TEXT,
      source: 'text',
      content: TEXT,
      chars: TEXT.length,
      chunks: 1,
    });
    const [{ tsv }] = await sql`
      select (setweight(to_tsvector('portuguese', ${TEXT}), 'A') || to_tsvector('portuguese', ${TEXT}))::text as tsv`;
    await insert('kb_chunks', { document_id: document, position: 0, text: TEXT, tsv });
    empty = empty.filter(([table]) => !['kb_documents', 'kb_chunks'].includes(table));
  }
  // again while it helps: a row may need one of a table further on
  for (let before = Infinity; empty.length < before; ) {
    before = empty.length;
    const left = [];
    for (const [table] of empty) {
      const refusal = await fill(table, known);
      if (refusal !== null) left.push([table, refusal]);
    }
    empty = left;
  }
  process.stdout.write(`${JSON.stringify(empty)}\n`);
} finally {
  await sql.end();
}
