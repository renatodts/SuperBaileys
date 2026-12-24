// What decides whether an update kept everything (AD-147): pure, tested by scripts/ci/update.test.ts and used
// by update.mjs. A `problem` is one line of text; none means that the update is good.

const LINE =
  /^(?:(written)|(v\d+\.\d+\.\d+) (changed|dropped|removed)) ([a-z0-9_]+)(?:\.([a-z0-9_]+))?\s+(\S.*)$/;

/** Reads update-accepted.txt. Throws on a line that it does not understand. */
export function parseAccepted(text) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const m = LINE.exec(line);
      const [, written, version = null, kind = written, table, column = null, reason] = m ?? [];
      const wanted = { written: !!column, changed: !!column, removed: !column, dropped: true };
      if (!m || !wanted[kind]) throw new Error(`update-accepted.txt: cannot read "${line}"`);
      return { version, kind, table, column, reason };
    });
}

const show = (value) => {
  const text = JSON.stringify(value) ?? 'nothing';
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
};
/** JSON objects of Postgres (`jsonb`) come with their keys in a fixed order, so equal text is an equal value. */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Compares the rows before and after: `{ [table]: { key, columns, rows } }`, where a table that is gone is missing
 * and a column that is gone is not in `columns`. `ignore` has the ids of rows that the test itself changes.
 */
export function compareRows(before, after, { accepted = [], from, ignore = [] }) {
  const problems = [];
  const lines = accepted.filter((a) => a.version === null || a.version === from);
  const used = new Set();
  const allows = (kind, table, column = null) => {
    const line = lines.find((a) => a.kind === kind && a.table === table && a.column === column);
    if (line) used.add(line);
    return !!line;
  };
  let compared = 0;
  for (const [table, old] of Object.entries(before)) {
    const now = after[table];
    if (!now) {
      if (!allows('dropped', table))
        problems.push(`${table}: the version before cannot read it any more`);
      continue;
    }
    const columns = old.columns.filter((c) => {
      if (now.columns.includes(c)) return true;
      if (!allows('dropped', table, c))
        problems.push(`${table}.${c}: the version before cannot read it any more`);
      return false;
    });
    const key = old.key.length > 0 ? old.key : old.columns;
    if (key.some((c) => !columns.includes(c))) {
      if (old.rows.length > 0)
        problems.push(`${table}: its key is gone, so its rows cannot be compared`);
      continue;
    }
    const keyOf = (row) => JSON.stringify(key.map((c) => row[c]));
    const found = new Map(now.rows.map((row) => [keyOf(row), row]));
    const lost = [];
    const changed = new Map();
    for (const row of old.rows) {
      compared += 1;
      const there = found.get(keyOf(row));
      if (!there) {
        lost.push(keyOf(row));
        continue;
      }
      if (ignore.includes(row.id)) continue;
      for (const c of columns) {
        if (!same(row[c], there[c])) changed.set(c, [...(changed.get(c) ?? []), [row, there]]);
      }
    }
    if (lost.length > 0 && !allows('removed', table))
      problems.push(`${table}: ${lost.length} of ${old.rows.length} rows are gone, as ${lost[0]}`);
    for (const [c, rows] of changed) {
      if (allows('written', table, c) || allows('changed', table, c)) continue;
      const [row, there] = rows[0];
      problems.push(
        `${table}.${c}: ${rows.length} of ${old.rows.length} rows have another value, as ${keyOf(row)}: ${show(row[c])} is now ${show(there[c])}`,
      );
    }
  }
  if (compared === 0) problems.push('there was no row to compare');
  for (const a of lines) {
    if (a.version !== null && !used.has(a))
      problems.push(
        `update-accepted.txt: nothing needs "${a.version} ${a.kind} ${a.table}${a.column ? `.${a.column}` : ''}" any more`,
      );
  }
  return { problems, compared, used: [...used] };
}

/**
 * Compares what each person saw before and after: `{ [email]: { [list]: string[] } }`. A list must be the same,
 * no fewer and no more; `messages` may have new ones.
 */
export function compareSeen(before, after) {
  const problems = [];
  let compared = 0;
  for (const [who, lists] of Object.entries(before)) {
    for (const [list, items] of Object.entries(lists)) {
      const now = after[who]?.[list] ?? [];
      const missing = items.filter((i) => !now.includes(i));
      const more = list === 'messages' ? [] : now.filter((i) => !items.includes(i));
      compared += items.length;
      if (missing.length > 0)
        problems.push(
          `${who} lost ${missing.length} of ${items.length} ${list}, as ${show(missing[0])}`,
        );
      if (more.length > 0)
        problems.push(`${who} sees ${more.length} ${list} more, as ${show(more[0])}`);
    }
  }
  for (const list of [
    'workspaces',
    'conversations',
    'messages',
    'contacts',
    'numbers',
    'flows',
    'deals',
  ]) {
    if (!Object.values(before).some((lists) => lists[list]?.length > 0))
      problems.push(`nobody saw any ${list} before the update, so there was nothing to compare`);
  }
  return { problems, compared };
}
