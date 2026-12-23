import { z } from 'zod';

/**
 * Special messages (62-special-messages, AD-081): menus, polls, events, contact cards and messages
 * WhatsApp shows only on the phone. The message keeps an ordinary kind and an equivalent text that
 * bots, the AI and previews read; this structure is only what the bubble draws.
 */

/** The composed text of a special message: the AI reads 2000 characters of each message. */
export const SPECIAL_TEXT_MAX = 1900;
/** A structure bigger than this is dropped; the text stays. */
export const SPECIAL_MAX_BYTES = 64 * 1024;

export const POLL_QUESTION_MAX = 255;
export const POLL_OPTION_MAX = 100;
export const POLL_OPTIONS_MIN = 2;
export const POLL_OPTIONS_MAX = 12;

const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** What Postgres refuses in text and jsonb: NUL goes, a lone surrogate becomes U+FFFD. */
export const storable = (s: string): string => s.replaceAll('\u0000', '').replace(LONE, '\uFFFD');

/**
 * A string Postgres stores in text and jsonb: no NUL, no lone surrogate, trimmed, at most `max`
 * UTF-16 units and never cut inside an emoji (criterion 9). Anything but a string reads as ''.
 */
export function cleanText(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  const s = storable(v).trim();
  if (s.length <= max) return s;
  let end = max - 1;
  const c = s.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end -= 1;
  return `${s.slice(0, end)}…`;
}

const short = z.string().max(300);
const long = z.string().max(4096);

const actionSchema = z.object({
  type: z.enum(['reply', 'url', 'call', 'copy']),
  text: short,
  /** The address, the phone or the code. */
  value: z.string().max(2000).optional(),
});
export type WaMenuAction = z.infer<typeof actionSchema>;

const cardSchema = z.object({
  title: short.optional(),
  body: long.optional(),
  footer: short.optional(),
  actions: z.array(actionSchema).max(30).optional(),
});

const menuSchema = cardSchema.extend({
  type: z.literal('menu'),
  /** The label of the button that opens a list. */
  menuLabel: short.optional(),
  sections: z
    .array(
      z.object({
        title: short.optional(),
        rows: z.array(z.object({ title: short, description: short.optional() })).max(100),
      }),
    )
    .max(30)
    .optional(),
  cards: z.array(cardSchema).max(10).optional(),
});
export type WaMenu = z.infer<typeof menuSchema>;

const pollSchema = z.object({
  type: z.literal('poll'),
  question: short,
  options: z.array(short).max(20),
  multiple: z.boolean(),
});

export const waSpecialSchema = z.discriminatedUnion('type', [
  menuSchema,
  pollSchema,
  z.object({
    type: z.literal('event'),
    name: short,
    description: long.optional(),
    place: short.optional(),
    startsAt: z.string().datetime().optional(),
    endsAt: z.string().datetime().optional(),
    link: z.string().max(2000).optional(),
    canceled: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('contacts'),
    contacts: z.array(z.object({ name: short, phones: z.array(short).max(5) })).max(20),
  }),
  /** The row a person picked in a list: its title is the message's text. */
  z.object({ type: z.literal('choice'), description: short }),
  /** Its sender or WhatsApp keeps it off linked devices: nothing of it is stored (criterion 5). */
  z.object({ type: z.literal('phone_only') }),
]);
export type WaSpecial = z.infer<typeof waSpecialSchema>;

/** One line somebody typed: storable, trimmed, not empty. */
const line = (max: number) =>
  z
    .string()
    .transform((s) => storable(s).trim())
    .pipe(z.string().min(1).max(max));

/** A poll to send (door 4): WhatsApp's own limits. */
export const waPollSchema = z.object({
  question: line(POLL_QUESTION_MAX),
  options: z
    .array(line(POLL_OPTION_MAX))
    .min(POLL_OPTIONS_MIN)
    .max(POLL_OPTIONS_MAX)
    .refine((o) => new Set(o).size === o.length, 'repeated_option'),
  multiple: z.boolean(),
});
export type WaPoll = z.infer<typeof waPollSchema>;

/** A poll as text: what bots, the AI and previews read. */
export const pollText = (p: { question: string; options: string[] }) =>
  withOptions(
    [`Enquete: ${p.question}`],
    p.options.map((o) => `- ${o}`),
  );

/** Contact cards as text: a name and its phones on each line. */
export const contactsText = (people: { name: string; phones: string[] }[]) =>
  withOptions(
    [],
    people.map((p) => [p.name, p.phones.join(', ')].filter(Boolean).join(': ')),
  );

/**
 * The equivalent text: the message, then its options one per line, at most `SPECIAL_TEXT_MAX`. A
 * long body is shortened, down to 300 characters, before the options are (criterion 9).
 */
export function withOptions(body: (string | undefined)[], options: string[]): string {
  const full = cleanText(body.filter(Boolean).join('\n'), SPECIAL_TEXT_MAX);
  const reserved = Math.min(full.length, 300) + 1;
  const opts = cleanText(options.join('\n'), SPECIAL_TEXT_MAX - reserved);
  const head = cleanText(full, SPECIAL_TEXT_MAX - (opts ? opts.length + 1 : 0));
  return [head, opts].filter(Boolean).join('\n');
}
