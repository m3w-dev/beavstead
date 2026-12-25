import 'server-only';

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const MIN_PACKED_LENGTH = IV_LENGTH + TAG_LENGTH;

/** Structural view of vault key configuration consumed by the cipher. */
export interface VaultCipherKeyConfig {
  readonly activeVersion: number;
  readonly keys: ReadonlyMap<number, Buffer>;
}

export interface SecretEncryptionContext {
  readonly householdId: string;
  readonly modId: string;
  readonly name: string;
}

export interface EncryptedSecret {
  readonly ciphertext: Uint8Array;
  readonly keyVersion: number;
}

export interface VaultCipher {
  encrypt(plaintext: string, context: SecretEncryptionContext): EncryptedSecret;
  decrypt(encrypted: EncryptedSecret, context: SecretEncryptionContext): string;
}

/** Thrown when an encrypted vault secret cannot be decrypted safely. */
export class VaultDecryptError extends Error {
  constructor(message = 'Unable to decrypt vault secret', options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'VaultDecryptError';
  }
}

function buildAad(context: SecretEncryptionContext, keyVersion: number): Buffer {
  return Buffer.from(
    JSON.stringify([context.householdId, context.modId, context.name, keyVersion]),
    'utf8',
  );
}

function requireKey(config: VaultCipherKeyConfig, keyVersion: number): Buffer {
  const key = config.keys.get(keyVersion);
  if (key === undefined) {
    throw new VaultDecryptError('Vault key version is not configured');
  }
  return key;
}

export function createAesGcmCipher(config: VaultCipherKeyConfig): VaultCipher {
  return {
    encrypt(plaintext: string, context: SecretEncryptionContext): EncryptedSecret {
      const keyVersion = config.activeVersion;
      const key = requireKey(config, keyVersion);
      const iv = randomBytes(IV_LENGTH);
      const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_LENGTH });
      cipher.setAAD(buildAad(context, keyVersion));
      const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      const packed = Buffer.concat([iv, tag, body]);
      return { ciphertext: new Uint8Array(packed), keyVersion };
    },

    decrypt(encrypted: EncryptedSecret, context: SecretEncryptionContext): string {
      const key = requireKey(config, encrypted.keyVersion);

      if (!(encrypted.ciphertext instanceof Uint8Array)) {
        throw new VaultDecryptError('Encrypted vault secret has an invalid payload');
      }
      const packed = Buffer.from(
        encrypted.ciphertext.buffer,
        encrypted.ciphertext.byteOffset,
        encrypted.ciphertext.byteLength,
      );
      if (packed.length < MIN_PACKED_LENGTH) {
        throw new VaultDecryptError('Encrypted vault secret payload is truncated');
      }

      const iv = packed.subarray(0, IV_LENGTH);
      const tag = packed.subarray(IV_LENGTH, MIN_PACKED_LENGTH);
      const body = packed.subarray(MIN_PACKED_LENGTH);

      try {
        const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_LENGTH });
        decipher.setAAD(buildAad(context, encrypted.keyVersion));
        decipher.setAuthTag(tag);
        const plaintext = Buffer.concat([decipher.update(body), decipher.final()]);
        return plaintext.toString('utf8');
      } catch (cause) {
        throw new VaultDecryptError('Unable to decrypt vault secret', { cause });
      }
    },
  };
}
