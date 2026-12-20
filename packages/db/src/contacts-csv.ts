// CSV contract of the contact import (08-crm door 2). Pure, so the tests reach every case.

export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 10_000;

/** UTF-8 (BOM dropped); a file that is not valid UTF-8 is read as Windows-1252 (Excel). */
export function decodeCsv(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder('windows-1252').decode(bytes);
  }
  // Control characters other than tab and line breaks are dropped: Postgres refuses NUL in
  // text, and no cell needs them (review finding 3).
  // biome-ignore lint/suspicious/noControlCharactersInRegex: finding control characters is the point
  return text.replace(/^\uFEFF/, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

/** `,`, `;` or tab: the one that appears most often outside quotes in the header line. */
export function detectDelimiter(text: string): ',' | ';' | '\t' {
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && ch in counts) counts[ch as keyof typeof counts] += 1;
  }
  const best = (Object.entries(counts) as [',' | ';' | '\t', number][]).sort(
    (a, b) => b[1] - a[1],
  )[0];
  return best && best[1] > 0 ? best[0] : ',';
}

export interface CsvRow {
  /** Physical line where the row starts, counted from 1 (the header is line 1). */
  line: number;
  cells: string[];
}

/**
 * RFC 4180: quoted cells may hold the delimiter, `""` and line breaks; CRLF and LF both end a
 * row; blank lines are skipped. Stops once `maxRows` data rows are read plus one, so a huge file
 * is refused without parsing all of it.
 */
export function parseCsv(
  text: string,
  maxRows = IMPORT_MAX_ROWS,
): { header: string[]; rows: CsvRow[]; tooMany: boolean } {
  const delim = detectDelimiter(text);
  const out: CsvRow[] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  let header: string[] | null = null;
  let tooMany = false;
  const endRow = () => {
    cells.push(cell);
    cell = '';
    const blank = cells.length === 1 && cells[0]?.trim() === '';
    if (!blank) {
      if (!header) header = cells;
      else out.push({ line: rowLine, cells });
    }
    cells = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else {
        if (ch === '\n') line++;
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell.trim() === '') {
      cell = '';
      quoted = true;
    } else if (ch === delim) {
      cells.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
      line++;
      rowLine = line;
      if (out.length > maxRows) {
        tooMany = true;
        break;
      }
    } else {
      cell += ch;
    }
  }
  if (!tooMany && (cell !== '' || cells.length > 0)) endRow();
  if (out.length > maxRows) tooMany = true;
  return { header: header ?? [], rows: out, tooMany };
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

export const NAME_HEADERS = ['nome', 'name'];
/** In this order per row; the first cell that gives a valid phone wins (criterion 33a). */
export const PHONE_HEADERS = [['whatsapp'], ['celular'], ['telefone', 'phone']];
export const TAG_HEADERS = ['etiquetas', 'tags'];

export interface ColumnMap {
  name: number | null;
  /** Phone columns in priority order. */
  phones: number[];
  tags: number | null;
  /** Field key -> column. */
  fields: Map<string, number>;
  unknown: string[];
}

/**
 * Maps the header to columns, ignoring case, accents and surrounding spaces. Built-in headers win
 * over a custom field label with the same text; a field is also matched by its key.
 */
export function mapColumns(header: string[], fields: { key: string; label: string }[]): ColumnMap {
  const map: ColumnMap = { name: null, phones: [], tags: null, fields: new Map(), unknown: [] };
  const phoneAt: { rank: number; col: number }[] = [];
  header.forEach((raw, col) => {
    const h = fold(raw);
    if (!h) return;
    if (NAME_HEADERS.includes(h)) {
      if (map.name === null) map.name = col;
      return;
    }
    const rank = PHONE_HEADERS.findIndex((group) => group.includes(h));
    if (rank >= 0) {
      phoneAt.push({ rank, col });
      return;
    }
    if (TAG_HEADERS.includes(h)) {
      if (map.tags === null) map.tags = col;
      return;
    }
    const byKey = fields.find((f) => fold(f.key) === h);
    const byLabel = fields.find((f) => fold(f.label) === h);
    const field = byKey ?? byLabel;
    if (field && !map.fields.has(field.key)) {
      map.fields.set(field.key, col);
      return;
    }
    map.unknown.push(raw.trim());
  });
  map.phones = phoneAt.sort((a, b) => a.rank - b.rank || a.col - b.col).map((p) => p.col);
  return map;
}

/** Tag names of a cell, separated by `,` or `|`, trimmed, empty ones dropped. */
export function splitTags(cell: string | undefined): string[] {
  if (!cell) return [];
  return cell
    .split(/[,|]/)
    .map((t) => t.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
}
