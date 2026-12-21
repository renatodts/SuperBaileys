// Failure codes of an AI call (13-ai-agents criteria 6, 8, 12-14). The api answers them as
// `{ok: false, code, status?, message?}`; the web maps each code to its text.

export type AiErrorCode =
  | 'invalid_url'
  | 'blocked_url'
  | 'ai_auth'
  | 'ai_model_not_found'
  | 'ai_rate_limited'
  | 'ai_timeout'
  | 'ai_unreachable'
  | 'ai_provider_error'
  | 'ai_bad_response'
  | 'ai_key_unreadable'
  | 'ai_models_unavailable'
  /** The provider's free allowance for the day or month is used up (AD-058): not retried. */
  | 'ai_quota_exhausted';

export class AiError extends Error {
  constructor(
    readonly code: AiErrorCode,
    readonly status?: number,
    /** The provider's own message, already cut and redacted (criterion 13). */
    readonly providerMessage?: string,
  ) {
    super(code);
    this.name = 'AiError';
  }

  toJSON(): { ok: false; code: AiErrorCode; status?: number; message?: string } {
    return {
      ok: false,
      code: this.code,
      ...(this.status !== undefined ? { status: this.status } : {}),
      ...(this.providerMessage ? { message: this.providerMessage } : {}),
    };
  }
}

export const PROVIDER_MESSAGE_MAX = 300;

/**
 * Whether a run of key characters looks like a secret rather than an identifier such as a model
 * id (21-ai-review-fixes criterion 6): `+` or `=`, or a segment that is long and has a digit or
 * both cases, or a mid-size segment mixing letters and digits.
 */
function looksLikeSecret(run: string): boolean {
  if (/[+=]/.test(run)) return true;
  return run.split(/[-_.:/]/).some((seg) => {
    const digit = /[0-9]/.test(seg);
    const letter = /[A-Za-z]/.test(seg);
    if (seg.length > 12 && (digit || (/[a-z]/.test(seg) && /[A-Z]/.test(seg)))) return true;
    return seg.length >= 6 && digit && letter;
  });
}

/**
 * Cuts a provider message to 300 characters after replacing the connection's key and anything
 * that looks like a key: `sk-...`, and runs of 20 or more key characters that are not shaped like
 * an identifier (`looksLikeSecret`). Model ids such as `gpt-4o-mini-2024-07-18` stay readable.
 */
export function redactProviderMessage(message: string, secrets: readonly string[] = []): string {
  let out = message;
  for (const s of secrets) {
    if (s && s.length >= 4) out = out.split(s).join('•••');
  }
  out = out
    .replace(/\b(sk|rk|pk)-[A-Za-z0-9_*.-]{4,}/g, '•••')
    .replace(/[A-Za-z0-9+/_=.:-]{20,}/g, (run) => (looksLikeSecret(run) ? '•••' : run))
    .replace(/\s+/g, ' ')
    .trim();
  return out.length > PROVIDER_MESSAGE_MAX ? `${out.slice(0, PROVIDER_MESSAGE_MAX - 1)}…` : out;
}
