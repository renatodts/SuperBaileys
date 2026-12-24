import {
  type BotHook,
  enqueueBotHook,
  forOldReaders,
  isGroupJid,
  WA_CONTACT_NAMES_PAGE,
  WA_CONTACT_NAMES_QUEUE,
  WA_EVENT_JOB_OPTIONS,
  WA_HISTORY_INBOUND_QUEUE,
  WA_JOB_OPTIONS,
  WA_QUEUES,
  type WaContactName,
  type WaContactNames,
  type WaGroupUpdate,
  type WaHistoryBatch,
  type WaInbound,
  type WaMessageUpdate,
  type WaSessionStatus,
  waContactNamesSchema,
  waGroupUpdateSchema,
  waHistoryBatchSchema,
  waInboundSchema,
  waMessageUpdateSchema,
  waSessionStatusSchema,
} from '@superbaileys/shared';
import { type ConnectionOptions, Queue } from 'bullmq';

/**
 * Publishes the gateway's events, each validated by its zod schema first (criterion 25).
 * Inbound messages, history batches, updates and group events are retried by the worker (AD-014); status events are not.
 */
export class Publisher {
  private readonly statusQ: Queue;
  private readonly inboundQ: Queue;
  private readonly updateQ: Queue;
  private readonly groupInboundQ: Queue;
  private readonly groupUpdateQ: Queue;
  private readonly historyQ: Queue;
  private readonly namesQ: Queue;

  constructor(
    private readonly connection: ConnectionOptions,
    private readonly prefix?: string,
  ) {
    this.statusQ = new Queue(WA_QUEUES.sessionStatus, { connection, prefix });
    this.inboundQ = new Queue(WA_QUEUES.inbound, { connection, prefix });
    this.updateQ = new Queue(WA_QUEUES.messageUpdate, { connection, prefix });
    this.groupInboundQ = new Queue(WA_QUEUES.groupInbound, { connection, prefix });
    this.groupUpdateQ = new Queue(WA_QUEUES.groupUpdate, { connection, prefix });
    this.historyQ = new Queue(WA_HISTORY_INBOUND_QUEUE, { connection, prefix });
    this.namesQ = new Queue(WA_CONTACT_NAMES_QUEUE, { connection, prefix });
  }

  async status(e: WaSessionStatus): Promise<void> {
    const event = waSessionStatusSchema.parse(e);
    await this.statusQ.add(event.type, await forOldReaders(event), WA_JOB_OPTIONS);
  }

  async inbound(e: WaInbound): Promise<void> {
    const event = waInboundSchema.parse(e);
    // Group chatter has its own lane, so it never delays one-to-one customers (AD-043).
    const queue = isGroupJid(event.chatJid) ? this.groupInboundQ : this.inboundQ;
    await queue.add(event.type, await forOldReaders(event), WA_EVENT_JOB_OPTIONS);
  }

  async group(e: WaGroupUpdate): Promise<void> {
    const event = waGroupUpdateSchema.parse(e);
    await this.groupUpdateQ.add(event.type, await forOldReaders(event), WA_EVENT_JOB_OPTIONS);
  }

  /** History batches: own lane, retried like inbound (26-history-sync criterion 2). */
  async history(e: WaHistoryBatch): Promise<void> {
    const event = waHistoryBatchSchema.parse(e);
    // v0.1.0 asks for the organization in each message too
    const messages = await Promise.all(event.messages.map(forOldReaders));
    const job = await forOldReaders({ ...event, messages });
    await this.historyQ.add(event.type, job, WA_EVENT_JOB_OPTIONS);
  }

  /** Names of synced contacts, a page at a time: own lane (68-contact-names criterion 1). */
  async names(ctx: Omit<WaContactNames, 'type' | 'at' | 'entries'>, entries: WaContactName[]) {
    for (let i = 0; i < entries.length; i += WA_CONTACT_NAMES_PAGE) {
      const event = waContactNamesSchema.parse({
        type: 'wa.contact.names',
        ...ctx,
        at: new Date().toISOString(),
        entries: entries.slice(i, i + WA_CONTACT_NAMES_PAGE),
      });
      await this.namesQ.add(event.type, await forOldReaders(event), WA_EVENT_JOB_OPTIONS);
    }
  }

  async update(e: WaMessageUpdate): Promise<void> {
    const event = waMessageUpdateSchema.parse(e);
    await this.updateQ.add(event.type, await forOldReaders(event), WA_EVENT_JOB_OPTIONS);
  }

  /** The answer of a number lookup, back to the webhook call (51-http-integrations door 6). */
  async hook(e: Omit<BotHook, 'type' | 'at'>): Promise<void> {
    await enqueueBotHook(this.connection, e, { prefix: this.prefix });
  }

  async close(): Promise<void> {
    await Promise.all([
      this.statusQ.close(),
      this.inboundQ.close(),
      this.updateQ.close(),
      this.groupInboundQ.close(),
      this.groupUpdateQ.close(),
      this.historyQ.close(),
      this.namesQ.close(),
    ]);
  }
}
