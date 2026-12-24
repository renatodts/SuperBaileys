import { z } from 'zod';
import { forOldReaders, ofWorkspace } from './legacy-names.js';

/**
 * Realtime (AD-016): services publish ids-only events on one Redis pub/sub channel; the api
 * forwards each to the browsers of its workspace as Server-Sent Events. Never put
 * message text, names or any content in an event (03-inbox Must never).
 */
export const REALTIME_CHANNEL = 'rt:events';

/**
 * Options of every ioredis connection that subscribes. ioredis sends a `subscribe` as soon as the
 * socket is connected, and its ready check (`INFO`) is then refused; it reconnects without the
 * subscription, "ready" and deaf for good. Redis takes a `subscribe` even while it loads, so these
 * connections need no ready check.
 *
 * It also waits to tell Redis its own name and version before it is "ready". A connection that drops
 * after the `subscribe` and before that comes back without the subscription too, so it tells nothing.
 */
export const SUBSCRIBER_REDIS = {
  maxRetriesPerRequest: null,
  enableReadyCheck: false,
  disableClientInfo: true,
} as const;

export const realtimeEventSchema = ofWorkspace(
  z
    .object({
      workspaceId: z.string().uuid(),
      /** `history`: a number's history sync progress moved (28-history-progress door 2). */
      kind: z.enum([
        'conversation',
        'message',
        'number',
        'contact',
        'deal',
        'history',
        // 57-inbox-replies door 4: who views a conversation changed; the customer is typing
        'viewing',
        'typing',
        // 71-store-orders door 4: an order of the store arrived or was linked to a contact
        'order',
      ]),
      conversationId: z.string().uuid().optional(),
      /** 08-crm door 3: a contact, its tags or its fields changed (absent after an import). */
      contactId: z.string().uuid().optional(),
      /** 09-sales door 2: a deal changed (absent after a stage change). */
      dealId: z.string().uuid().optional(),
      numberId: z.string().uuid().optional(),
      /** Only with `typing`: what the customer is doing, never what they write. */
      typing: z.enum(['composing', 'recording', 'paused']).optional(),
    })
    .strict(),
);
export type RealtimeEvent = z.infer<typeof realtimeEventSchema>;

/** Publishes one event; anything that can `publish` (an ioredis client) works. */
export async function publishRealtime(
  redis: { publish: (channel: string, message: string) => Promise<unknown> },
  event: RealtimeEvent,
): Promise<void> {
  await redis.publish(
    REALTIME_CHANNEL,
    JSON.stringify(await forOldReaders(realtimeEventSchema.parse(event))),
  );
}
