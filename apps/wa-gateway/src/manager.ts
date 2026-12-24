import type { Logger } from '@superbaileys/config';
import { numbersToRun } from '@superbaileys/db';
import { WA_KEYS } from '@superbaileys/shared';
import type { Redis } from 'ioredis';
import { Session, type SessionDeps } from './session.js';

export interface ManagerOptions {
  reconcileMs: number;
  /** Subscriber-mode Redis connection for `wa:control` nudges. */
  subscriber: Redis;
}

/**
 * Reconciles intent in `wa_numbers` with the sessions this gateway holds (AD-009): starts numbers
 * that should run and are free, stops held numbers that should not, and logs out on request.
 */
export class GatewayManager {
  readonly sessions = new Map<string, Session>();
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private again = false;
  private stopping = false;
  /** Logouts that may wait for a connection, beside the passes so no other number waits (AD-146). */
  private readonly unlinks = new Set<Promise<unknown>>();
  private readonly log: Logger;

  constructor(
    private readonly deps: SessionDeps,
    private readonly options: ManagerOptions,
  ) {
    this.log = deps.logger.child({ component: 'manager' });
  }

  async start(): Promise<void> {
    await this.options.subscriber.subscribe(WA_KEYS.control);
    this.options.subscriber.on('message', (channel, message) => {
      if (channel !== WA_KEYS.control) return;
      void this.reconcile();
      try {
        const { numberId } = JSON.parse(message) as { numberId?: string };
        const held = numberId ? this.sessions.get(numberId) : undefined;
        if (held) void held.maybeRequestPairing().catch(() => undefined);
      } catch {
        // a nudge is only a hint
      }
    });
    await this.reconcile();
    this.timer = setInterval(() => void this.reconcile(), this.options.reconcileMs);
    this.timer.unref();
  }

  /** Runs one reconcile pass; a call during a pass schedules exactly one more. */
  reconcile(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        try {
          await this.pass();
        } catch (err) {
          this.log.warn({ err }, 'reconcile failed');
        }
      } while (this.again && !this.stopping);
    })().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async pass(): Promise<void> {
    if (this.stopping) return;
    const wanted = await numbersToRun(this.deps.db);
    const wantedIds = new Set(wanted.map((n) => n.id));
    for (const [id, session] of this.sessions) {
      if (!wantedIds.has(id)) await session.stop('stopped');
      else if (session.isDead()) await session.stop('closed');
    }
    for (const n of wanted) {
      if (this.stopping) return;
      const held = this.sessions.get(n.id);
      if (held) {
        held.desiredVersion = n.desiredVersion;
        if (n.desiredState === 'logout') {
          const connected = held.isOpen;
          const done = this.beside(n.id, held.logout());
          if (connected) await done;
        }
        continue;
      }
      const session = new Session(n, this.deps, (s) => {
        if (this.sessions.get(n.id) === s) this.sessions.delete(n.id);
      });
      this.sessions.set(n.id, session);
      const started = this.run(n.id, session);
      if (n.desiredState === 'logout') void this.beside(n.id, started);
      else await started;
    }
  }

  private async run(id: string, session: Session): Promise<void> {
    try {
      const ok = await session.start();
      if (!ok && this.sessions.get(id) === session) this.sessions.delete(id);
    } catch (err) {
      this.log.error({ err, numberId: id }, 'session start failed');
      if (this.sessions.get(id) === session) this.sessions.delete(id);
    }
  }

  private beside(numberId: string, work: Promise<void>): Promise<void> {
    const done = work
      .catch((err) => this.log.error({ err, numberId }, 'logout failed'))
      .finally(() => this.unlinks.delete(done));
    this.unlinks.add(done);
    return done;
  }

  /** Ends every session without logout and releases every lock (criterion 10). */
  async shutdown(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    await this.options.subscriber.unsubscribe().catch(() => undefined);
    await this.running?.catch(() => undefined);
    await Promise.all([...this.sessions.values()].map((s) => s.stop('shutdown')));
    await Promise.all(this.unlinks);
  }

  counts(): { held: number; connected: number } {
    let connected = 0;
    for (const s of this.sessions.values()) if (s.isOpen) connected++;
    return { held: this.sessions.size, connected };
  }
}
