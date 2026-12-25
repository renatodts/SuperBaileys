// How a document of the knowledge base is split into passages (36-knowledge-base criterion 5,
// 132-knowledge-by-meaning S1): one subject per passage, so what is found is about one thing.
// Pure text rules with no database: `knowledge.ts` stores what comes out.

export const CHUNK_MAX = 1200;
export const CHUNK_OVERLAP = 150;
/** Subjects shorter than this are joined with the next one: alone they say too little. */
export const SUBJECT_MIN = 150;
/** Paragraphs under one title are joined up to about this size. */
export const PARAGRAPHS_TARGET = 500;
const TITLE_MAX = 100;
/** The longest line that opens a subject: a question or a marked heading. */
const QUESTION_MAX = 200;

/** The splitting rules a stored document was split with; a lower number is split again. */
export const CHUNKER_VERSION = 2;

// ------------------------------------------------------------------ long text

function cutPoint(window: string, final: boolean): number {
  if (final) return window.length;
  const min = Math.floor(window.length * 0.4);
  const paragraph = window.lastIndexOf('\n\n');
  if (paragraph >= min) return paragraph;
  let sentence = -1;
  for (const m of window.matchAll(/[.!?…](?=\s)|\n/g)) {
    if (m.index !== undefined) sentence = m.index + (m[0] === '\n' ? 0 : 1);
  }
  if (sentence >= min) return sentence;
  const space = window.lastIndexOf(' ');
  if (space >= min) return space;
  // never inside a surrogate pair
  const last = window.charCodeAt(window.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? window.length - 1 : window.length;
}

/** The end of a passage, up to 150 characters, starting at a word. */
function overlapOf(chunk: string): string {
  if (chunk.length <= CHUNK_OVERLAP) return '';
  const tail = chunk.slice(-CHUNK_OVERLAP);
  const space = tail.search(/\s/);
  if (space < 0) return '';
  return tail.slice(space).trim();
}

/**
 * A text too long for one passage: cut at a blank line, else a sentence end, else a space; each
 * passage after the first starts with up to 150 characters of the end of the one before.
 */
function splitLong(text: string, max: number): string[] {
  const out: string[] = [];
  let rest = text.trim();
  let prefix = '';
  while (rest.length > 0) {
    const room = max - (prefix ? prefix.length + 1 : 0);
    const final = rest.length <= room;
    const at = cutPoint(rest.slice(0, room), final);
    const body = rest.slice(0, at).trim();
    rest = rest.slice(at).trim();
    if (!body) continue;
    out.push(prefix ? `${prefix}\n${body}` : body);
    prefix = rest.length > 0 ? overlapOf(body) : '';
  }
  return out;
}

// ------------------------------------------------------------------ subjects

const LIST_ITEM = /^([-*•·–]|\d+[.)])\s/;

/** Whether a line opens a subject; `alone` = it is a paragraph by itself. */
function opensSubject(line: string, alone: boolean): boolean {
  const s = line.trim();
  // a title goes on each of its passages: a longer line is a paragraph, whatever it starts with
  if (!s || s.length > QUESTION_MAX) return false;
  if (/^#{1,6}\s+\S/.test(s)) return true;
  if (/\?["”')*_]*$/.test(s) && !/^[-•·–]\s/.test(s)) return true;
  if (s.length > TITLE_MAX) return false;
  if (/[.,;!…]$/.test(s)) return false;
  // a line in capitals only, with a word of 3 letters or more and no price or number
  if (/\p{Lu}{3}/u.test(s) && !/\p{Ll}/u.test(s) && !/\d/.test(s)) return true;
  if (!alone || /^[-*•·–]\s/.test(s) || /R\$|\d{2}/.test(s)) return false;
  return /\p{L}{2}/u.test(s);
}

interface Subject {
  title: string;
  paragraphs: string[];
}

function subjectsOf(text: string): Subject[] {
  const out: Subject[] = [];
  let current: Subject = { title: '', paragraphs: [] };
  const open = (title: string) => {
    // a title right under another one, as a chapter and its first section, keeps both
    if (current.title && current.paragraphs.length === 0) {
      const joined = `${current.title}\n${title}`;
      if (joined.length <= QUESTION_MAX) {
        current.title = joined;
        return;
      }
    }
    if (current.title || current.paragraphs.length > 0) out.push(current);
    current = { title, paragraphs: [] };
  };
  const blocks = text.split(/\n\s*\n/).filter((b) => b.trim());
  blocks.forEach((block, i) => {
    const lines = block.split('\n');
    let body: string[] = [];
    const flush = () => {
      const p = body.join('\n').trim();
      if (p) current.paragraphs.push(p);
      body = [];
    };
    for (const line of lines) {
      const alone = lines.length === 1 && i < blocks.length - 1;
      if (opensSubject(line, alone)) {
        flush();
        open(line.trim());
      } else {
        body.push(line);
      }
    }
    flush();
  });
  if (current.title || current.paragraphs.length > 0) out.push(current);
  return out;
}

/** The passages of one subject; each starts with its title. */
function passagesOf(s: Subject): string[] {
  const head = s.title ? `${s.title}\n` : '';
  const room = CHUNK_MAX - head.length;
  const parts: string[] = [];
  let part = '';
  for (const p of s.paragraphs) {
    const joined = part ? `${part}\n\n${p}` : p;
    // the items of a list belong to the line that announces them
    const goesOn = LIST_ITEM.test(p) || part.endsWith(':');
    if (part && (joined.length > room || (part.length >= PARAGRAPHS_TARGET && !goesOn))) {
      parts.push(part);
      part = p;
    } else {
      part = joined;
    }
  }
  if (part) parts.push(part);
  if (parts.length === 0) return s.title ? [s.title] : [];
  return parts
    .flatMap((p) => (p.length > room ? splitLong(p, room) : [p]))
    .map((p) => `${head}${p}`);
}

/**
 * Splits a text into passages of at most 1,200 characters, one subject each: a title or a question
 * opens a subject and is repeated on each of its passages, and very short subjects are joined.
 */
export function chunkText(text: string): string[] {
  const out: string[] = [];
  let short = '';
  for (const s of subjectsOf(text.trim())) {
    for (const p of passagesOf(s)) {
      const joined = short ? `${short}\n\n${p}` : p;
      if (joined.length > CHUNK_MAX) {
        out.push(short);
        short = '';
      } else if (short) {
        short = '';
        if (joined.length < SUBJECT_MIN) short = joined;
        else out.push(joined);
        continue;
      }
      if (p.length < SUBJECT_MIN) short = p;
      else out.push(p);
    }
  }
  if (short) {
    const last = out.at(-1);
    if (last && last.length + short.length + 2 <= SUBJECT_MIN * 2) {
      out[out.length - 1] = `${last}\n\n${short}`;
    } else {
      out.push(short);
    }
  }
  return out;
}
