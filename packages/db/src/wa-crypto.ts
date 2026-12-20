import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/** Version byte of the `wa_auth_keys.value` layout (AD-010). */
const VERSION = 0x01;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export class AuthKeyUnreadableError extends Error {
  constructor() {
    super('wa_auth_keys value cannot be decrypted (APP_SECRET changed or row tampered)');
    this.name = 'AuthKeyUnreadableError';
  }
}

export interface AuthCipher {
  encrypt(plaintext: Buffer, aad: string): Buffer;
  /** Throws AuthKeyUnreadableError when the key, the AAD or the bytes do not match. */
  decrypt(value: Buffer, aad: string): Buffer;
}

/** Associated data binding a value to its row, so a value copied onto another row fails. */
export function authKeyAad(numberId: string, type: string, keyId: string): string {
  return `${numberId}:${type}:${keyId}`;
}

/**
 * AES-256-GCM for Baileys credentials, keyed by HKDF-SHA256 of APP_SECRET (AD-010).
 * Layout: version byte 0x01, iv (12), tag (16), ciphertext.
 */
export function createAuthCipher(appSecret: string): AuthCipher {
  return createSecretCipher(appSecret, 'wa_auth_keys/v1');
}

/**
 * The same layout for another kind of secret, keyed by its own HKDF `info` (AD-010, AD-034):
 * `ai_connections/v1` for AI keys. Throws AuthKeyUnreadableError like `createAuthCipher`.
 */
export function createSecretCipher(appSecret: string, info: string): AuthCipher {
  const key = Buffer.from(hkdfSync('sha256', appSecret, 'superbaileys', info, 32) as ArrayBuffer);
  return {
    encrypt(plaintext, aad) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(aad, 'utf8'));
      const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), body]);
    },
    decrypt(value, aad) {
      if (value.length < 1 + IV_BYTES + TAG_BYTES || value[0] !== VERSION) {
        throw new AuthKeyUnreadableError();
      }
      try {
        const iv = value.subarray(1, 1 + IV_BYTES);
        const tag = value.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
        const decipher = createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAAD(Buffer.from(aad, 'utf8'));
        decipher.setAuthTag(tag);
        return Buffer.concat([
          decipher.update(value.subarray(1 + IV_BYTES + TAG_BYTES)),
          decipher.final(),
        ]);
      } catch {
        throw new AuthKeyUnreadableError();
      }
    },
  };
}
