import { bareJid } from './normalize.js';

export type Typing = 'composing' | 'recording' | 'paused';
export interface TypingEvent {
  conversationId: string;
  typing: Typing;
}

/** A state that goes on is told again at most this often (57-inbox-replies criterion 23). */
export const TYPING_REPEAT_MS = 3_000;

interface Watch {
  conversationId: string;
  jids: string[];
  until: number;
  state: Typing;
  toldAt: number;
}

/**
 * The one-to-one chats an attendant is looking at. Turns WhatsApp's presence of those chats into
 * typing events; every other chat, and a plain "online", is nobody's business and stays here.
 */
export class TypingWatches {
  private readonly byJid = new Map<string, Watch>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Starts or renews a watch; true when it is new and needs a subscription. */
  watch(conversationId: string, jids: string[], ms: number): boolean {
    const now = this.now();
    for (const [jid, w] of this.byJid) if (w.until <= now) this.byJid.delete(jid);
    const running = jids.map((j) => this.byJid.get(j)).find((w) => w !== undefined);
    if (running && jids.every((j) => this.byJid.get(j) === running)) {
      running.until = now + ms;
      running.conversationId = conversationId;
      return false;
    }
    const w: Watch = { conversationId, jids, until: now + ms, state: 'paused', toldAt: 0 };
    for (const jid of jids) this.byJid.set(jid, w);
    return true;
  }

  /** Baileys names WhatsApp's `paused` `available`, and a voice recording `recording`. */
  update(u: {
    id: string;
    presences: Record<string, { lastKnownPresence: string }>;
  }): TypingEvent | null {
    const w = this.byJid.get(bareJid(u.id) ?? '');
    const now = this.now();
    if (!w || w.until <= now) return null;
    const known = Object.values(u.presences)[0]?.lastKnownPresence;
    if (!known) return null;
    const state: Typing = known === 'composing' || known === 'recording' ? known : 'paused';
    if (state === w.state && (state === 'paused' || now - w.toldAt < TYPING_REPEAT_MS)) return null;
    w.state = state;
    w.toldAt = now;
    return { conversationId: w.conversationId, typing: state };
  }

  clear(): void {
    this.byJid.clear();
  }
}
