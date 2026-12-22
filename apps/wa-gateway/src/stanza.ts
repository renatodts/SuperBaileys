import type { BinaryNode } from 'baileys';

/** What the gateway remembers of the stanza a message came in (67-automatic-replies). */
export interface StanzaNote {
  /** WhatsApp says the Business app sent it by itself: a greeting or an away message. */
  automatic: boolean;
  /** Tag and attribute names only, for the log, and the `auto_response` kind when it is a known one. */
  shape: string;
}

const KEPT = 1000;
const NO = new Set(['', 'false', '0', 'none']);
/** Values safe to log; any other is logged as `other`. */
const KINDS = new Set([
  'greeting',
  'greeting_message',
  'away',
  'away_message',
  'true',
  'false',
  '0',
  '1',
  'none',
]);

const childrenOf = (node: BinaryNode): BinaryNode[] =>
  Array.isArray(node.content) ? node.content : [];

const autoResponse = (child: BinaryNode) =>
  child.tag === 'biz' ? (child.attrs?.auto_response ?? '').trim().toLowerCase() : '';

/** `<automated/>`, or `<biz auto_response="...">` that does not say no (criterion 1). */
export const isAutomaticStanza = (node: BinaryNode): boolean =>
  childrenOf(node).some((c) => c.tag === 'automated' || !NO.has(autoResponse(c)));

/** `message[id,recipient,t] biz[auto_response]=greeting enc[type,v]` (criterion 2). */
export function stanzaShape(node: BinaryNode): string {
  const names = (n: BinaryNode) => `${n.tag}[${Object.keys(n.attrs ?? {}).sort()}]`;
  const children = childrenOf(node).map((c) => {
    const kind = autoResponse(c);
    return kind ? `${names(c)}=${KINDS.has(kind) ? kind : 'other'}` : names(c);
  });
  return [names(node), ...children].join(' ').slice(0, 500);
}

/**
 * Baileys drops the stanza's extra children, so they are noted here by message id as the stanza
 * arrives, before it is decrypted. Only the business's own one-to-one messages and marked ones
 * are kept, so busy groups push nothing out. A mark stays when a resend comes without it.
 */
export class StanzaNotes {
  private readonly notes = new Map<string, StanzaNote>();

  note(node: BinaryNode): void {
    const id = node.attrs?.id;
    if (!id) return;
    const automatic = isAutomaticStanza(node);
    // `recipient` is on the copy of a one-to-one message another device of this account sent
    if (!automatic && !node.attrs.recipient) return;
    const old = this.notes.get(id);
    this.notes.delete(id);
    this.notes.set(id, {
      automatic: automatic || !!old?.automatic,
      shape: old?.automatic && !automatic ? old.shape : stanzaShape(node),
    });
    for (const oldest of this.notes.keys()) {
      if (this.notes.size <= KEPT) break;
      this.notes.delete(oldest);
    }
  }

  of(id: string): StanzaNote | undefined {
    return this.notes.get(id);
  }
}
