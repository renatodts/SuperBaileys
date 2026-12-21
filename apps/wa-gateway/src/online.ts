/**
 * The number's own online state, for bot typing only (AD-068, fixes 43-bot-typing).
 *
 * WhatsApp shows a chat's "typing…" only while the sender is `available`. The gateway stays
 * offline otherwise (markOnlineOnConnect false, AD-027) so the business phone keeps its push
 * notifications. So a bot `composing` marks the number `available` first, and the keeper turns it
 * `unavailable` again 30 s after the last typing, or after 2 min online in a row. One keeper per
 * session: one state and one pair of timers per number, shared by every chat.
 */
export type OnlineState = 'available' | 'unavailable';

/** The number's own privacy, as WhatsApp answers it (`last` and `online` categories). */
export interface PrivacyOfNumber {
  last?: string;
  online?: string;
}

/**
 * Whether everyone can see the number online (AD-068): `online` "all", or "match_last_seen" with
 * last seen "all". Anything else, or no answer, means typing is skipped: a "typing…" from a
 * number whose online is hidden would be a state the official app never shows (Renato,
 * 2026-12-21).
 */
export function onlineVisible(p: PrivacyOfNumber | null | undefined): boolean {
  if (!p) return false;
  return p.online === 'all' || (p.online === 'match_last_seen' && p.last === 'all');
}

export interface OnlineKeeperOptions {
  /** Sends the number-wide presence. */
  send: (state: OnlineState) => Promise<void>;
  /** Ids-only log line on each change. */
  log: (msg: string, reason: string) => void;
  /**
   * The number's privacy (AD-068), asked before going online. Typing is skipped when the online
   * is not visible to everyone or the question fails. Leave out to always allow.
   */
  privacy?: () => Promise<PrivacyOfNumber>;
  idleMs?: number;
  capMs?: number;
  /** After a failed `available`, how long typing is skipped (no retry loop). */
  backoffMs?: number;
  now?: () => number;
}

export const ONLINE_IDLE_MS = 30_000;
export const ONLINE_CAP_MS = 120_000;
export const ONLINE_BACKOFF_MS = 60_000;

export class OnlineKeeper {
  private online = false;
  private idle: NodeJS.Timeout | undefined;
  private cap: NodeJS.Timeout | undefined;
  private failedAt = Number.NEGATIVE_INFINITY;
  /** When the cap last took the number offline: it stays offline for an idle period. */
  private cappedAt = Number.NEGATIVE_INFINITY;
  private closed = false;
  private going: Promise<boolean> | undefined;
  /** The last privacy verdict logged, so a hidden online is logged once, not per message. */
  private hiddenLogged: string | undefined;
  private readonly idleMs: number;
  private readonly capMs: number;
  private readonly backoffMs: number;
  private readonly now: () => number;

  constructor(private readonly o: OnlineKeeperOptions) {
    this.idleMs = o.idleMs ?? ONLINE_IDLE_MS;
    this.capMs = o.capMs ?? ONLINE_CAP_MS;
    this.backoffMs = o.backoffMs ?? ONLINE_BACKOFF_MS;
    this.now = o.now ?? Date.now;
  }

  get isOnline(): boolean {
    return this.online;
  }

  /**
   * Before a bot `composing`: be online, and stay so for another idle period. False means skip
   * the typing (offline closed, or `available` failed recently); the message itself still goes.
   */
  async touch(): Promise<boolean> {
    if (this.closed) return false;
    if (!this.online) {
      // Concurrent chats share one `available` call.
      this.going ??= this.goOnline().finally(() => {
        this.going = undefined;
      });
      if (!(await this.going)) return false;
      if (this.closed) return false;
    }
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.offline('idle'), this.idleMs);
    this.idle.unref();
    return true;
  }

  private async goOnline(): Promise<boolean> {
    if (this.now() - this.failedAt < this.backoffMs) return false;
    // After the cap, offline for at least an idle period even if typing goes on.
    if (this.now() - this.cappedAt < this.idleMs) return false;
    if (!(await this.visible())) return false;
    if (this.closed) return false;
    try {
      await this.o.send('available');
    } catch (err) {
      this.failedAt = this.now();
      this.o.log('presence online failed', failureCode(err));
      return false;
    }
    if (this.closed) {
      // Closed while `available` was in flight: undo it at once.
      await this.o.send('unavailable').catch(() => undefined);
      return false;
    }
    this.online = true;
    this.o.log('presence online', 'bot_typing');
    this.cap = setTimeout(() => void this.offline('cap'), this.capMs);
    this.cap.unref();
    return true;
  }

  /** Whether WhatsApp shows this number online to everyone; logs a change of verdict once. */
  private async visible(): Promise<boolean> {
    if (!this.o.privacy) return true;
    let verdict: string;
    try {
      const p = await this.o.privacy();
      verdict = onlineVisible(p)
        ? 'visible'
        : `online_${p.online ?? 'none'}_last_${p.last ?? 'none'}`;
    } catch {
      verdict = 'privacy_unknown';
    }
    if (verdict !== this.hiddenLogged) {
      this.hiddenLogged = verdict;
      if (verdict !== 'visible') this.o.log('presence typing skipped', verdict);
    }
    return verdict === 'visible';
  }

  /** Mark the number `unavailable` (idle, cap, socket open, teardown). Never throws. */
  async offline(reason: string): Promise<void> {
    if (this.closed && reason !== 'teardown') return;
    this.clearTimers();
    const was = this.online;
    this.online = false;
    if (reason === 'cap') this.cappedAt = this.now();
    try {
      await this.o.send('unavailable');
      if (was) this.o.log('presence offline', reason);
    } catch (err) {
      if (reason === 'connect' || this.closed) return;
      // Still online for WhatsApp: try again after another idle period, never in a loop.
      this.o.log('presence offline failed', failureCode(err));
      if (was) {
        this.online = true;
        this.idle = setTimeout(() => void this.offline('idle'), this.idleMs);
        this.idle.unref();
      }
    }
  }

  /** Teardown: no more online, timers gone. Sends `unavailable` when told the socket is usable. */
  async close(socketUsable: boolean): Promise<void> {
    this.closed = true;
    if (socketUsable && this.online) await this.offline('teardown');
    this.clearTimers();
    this.online = false;
  }

  private clearTimers(): void {
    if (this.idle) clearTimeout(this.idle);
    if (this.cap) clearTimeout(this.cap);
    this.idle = undefined;
    this.cap = undefined;
  }
}

/** A fixed code for the log: an error message may carry more than ids (AD-006). */
function failureCode(err: unknown): string {
  return (err as Error)?.message === 'no push name' ? 'no_push_name' : 'send_failed';
}
