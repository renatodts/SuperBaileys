import type { TenantContext } from '@superbaileys/db';
import { REALTIME_CHANNEL, type RealtimeEvent, realtimeEventSchema } from '@superbaileys/shared';
import type { Redis } from 'ioredis';

export interface RealtimeClient {
  /** What the stream may see; replaced every 60 s, null closes it (criterion 8). */
  ctx: TenantContext | null;
  send: (event: RealtimeEvent) => void;
  /** Ends the stream; the browser's EventSource reconnects by itself. */
  close: () => void;
}

/** Whether a session with `ctx` may see `event` (criterion 8). */
export function visibleTo(ctx: TenantContext | null, event: RealtimeEvent): boolean {
  if (!ctx || ctx.agencyId !== event.agencyId) return false;
  return ctx.companyIds === '*' || ctx.companyIds.includes(event.companyId);
}

/** One Redis subscription per api process, fanned out to its SSE streams (AD-016). */
export class RealtimeHub {
  private readonly clients = new Set<RealtimeClient>();

  constructor(private readonly subscriber: Redis) {}

  async start(): Promise<void> {
    this.subscriber.on('message', (channel: string, message: string) => {
      if (channel !== REALTIME_CHANNEL) return;
      let event: RealtimeEvent;
      try {
        event = realtimeEventSchema.parse(JSON.parse(message));
      } catch {
        return;
      }
      this.dispatch(event);
    });
    await this.subscriber.subscribe(REALTIME_CHANNEL);
  }

  dispatch(event: RealtimeEvent): void {
    for (const c of this.clients) if (visibleTo(c.ctx, event)) c.send(event);
  }

  add(client: RealtimeClient): () => void {
    this.clients.add(client);
    return () => this.clients.delete(client);
  }

  /**
   * Ends every stream, on shutdown: the browsers reconnect at once, through the proxy, to the
   * instance that replaces this one, and refetch what changed meanwhile.
   */
  closeAll(): void {
    for (const c of [...this.clients]) c.close();
  }

  get size(): number {
    return this.clients.size;
  }
}
