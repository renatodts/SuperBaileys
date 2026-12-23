import { DisconnectReason } from 'baileys';

export type CloseOutcome =
  | { kind: 'reconnect'; delayMs: number }
  | { kind: 'logged_out'; reason: string }
  | { kind: 'forbidden'; reason: string }
  | { kind: 'replaced'; reason: string }
  | { kind: 'qr_expired'; reason: string }
  | { kind: 'local' };

export interface CloseContext {
  statusCode: number | undefined;
  /** 1 for the first reconnect after the connection opened or was started. */
  attempt: number;
  /** `creds.account` is set: WhatsApp confirmed the link (a pairing request alone does not). */
  paired: boolean;
  /** This gateway ended the socket itself (stop, shutdown, lock lost, logout). */
  closedByUs: boolean;
}

export const MAX_BACKOFF_MS = 30_000;

/** 1, 2, 4, 8, 16 then 30 seconds (vision: "1, 2, 4, 8 seconds up to a ceiling"). */
export const backoffMs = (attempt: number) =>
  Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.max(0, attempt - 1));

/**
 * The gateway's reconnect decision for every close (AD-009), replacing Baileys' default so the
 * gateway always knows whether a reconnect is coming.
 */
export function decideOnClose(ctx: CloseContext): CloseOutcome {
  const code = ctx.statusCode;
  if (ctx.closedByUs) return { kind: 'local' };
  if (code === DisconnectReason.restartRequired) return { kind: 'reconnect', delayMs: 0 };
  if (code === DisconnectReason.loggedOut || code === DisconnectReason.multideviceMismatch) {
    return { kind: 'logged_out', reason: String(code) };
  }
  if (!ctx.paired) return { kind: 'qr_expired', reason: String(code ?? 'closed') };
  if (code === DisconnectReason.forbidden) return { kind: 'forbidden', reason: String(code) };
  if (code === DisconnectReason.connectionReplaced) return { kind: 'replaced', reason: 'replaced' };
  return { kind: 'reconnect', delayMs: backoffMs(ctx.attempt) };
}
