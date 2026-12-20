import { z } from 'zod';

/** Queue names (AD-005: open-source BullMQ only). Every job payload has a zod schema here. */
export const QUEUES = {
  system: 'system',
} as const;

export const systemPingSchema = z.object({
  type: z.literal('system.ping'),
  /** Unique id of the ping, recorded by the worker once processed. */
  id: z.string().uuid(),
  sentAt: z.string().datetime(),
  from: z.enum(['api', 'worker', 'wa-gateway']),
});

export type SystemPing = z.infer<typeof systemPingSchema>;

/** Redis set where the worker records processed ping ids. */
export const PROCESSED_PINGS_KEY = 'system:pings:processed';
