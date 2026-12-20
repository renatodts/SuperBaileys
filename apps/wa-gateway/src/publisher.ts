import {
  WA_EVENT_JOB_OPTIONS,
  WA_JOB_OPTIONS,
  WA_QUEUES,
  type WaInbound,
  type WaMessageUpdate,
  type WaSessionStatus,
  waInboundSchema,
  waMessageUpdateSchema,
  waSessionStatusSchema,
} from '@superbaileys/shared';
import { type ConnectionOptions, Queue } from 'bullmq';

/**
 * Publishes the gateway's events, each validated by its zod schema first (criterion 25).
 * Inbound messages and updates are retried by the worker (AD-014); status events are not.
 */
export class Publisher {
  private readonly statusQ: Queue;
  private readonly inboundQ: Queue;
  private readonly updateQ: Queue;

  constructor(connection: ConnectionOptions, prefix?: string) {
    this.statusQ = new Queue(WA_QUEUES.sessionStatus, { connection, prefix });
    this.inboundQ = new Queue(WA_QUEUES.inbound, { connection, prefix });
    this.updateQ = new Queue(WA_QUEUES.messageUpdate, { connection, prefix });
  }

  async status(e: WaSessionStatus): Promise<void> {
    const event = waSessionStatusSchema.parse(e);
    await this.statusQ.add(event.type, event, WA_JOB_OPTIONS);
  }

  async inbound(e: WaInbound): Promise<void> {
    const event = waInboundSchema.parse(e);
    await this.inboundQ.add(event.type, event, WA_EVENT_JOB_OPTIONS);
  }

  async update(e: WaMessageUpdate): Promise<void> {
    const event = waMessageUpdateSchema.parse(e);
    await this.updateQ.add(event.type, event, WA_EVENT_JOB_OPTIONS);
  }

  async close(): Promise<void> {
    await Promise.all([this.statusQ.close(), this.inboundQ.close(), this.updateQ.close()]);
  }
}
