import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { readVaultKeyConfig } from '../../../../../src/features/vault/config';
import {
  VaultDecryptError,
  createAesGcmCipher,
  type EncryptedSecret,
  type SecretEncryptionContext,
} from '../../../../../src/features/vault/data/crypto/aes-gcm-cipher';

const CONTEXT: SecretEncryptionContext = {
  householdId: 'household-1',
  modId: 'mod-1',
  name: 'provider-api-key',
};

function createConfig(keysByVersion: Record<number, Buffer>, activeVersion?: string) {
  const keys: Record<string, string> = {};
  for (const [version, key] of Object.entries(keysByVersion)) {
    keys[version] = key.toString('base64');
  }

  return readVaultKeyConfig({
    NODE_ENV: 'test',
    VAULT_KEYS: JSON.stringify(keys),
    ...(activeVersion === undefined ? {} : { VAULT_ACTIVE_KEY_VERSION: activeVersion }),
  });
}

function decryptError(fn: () => unknown): VaultDecryptError {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(VaultDecryptError);
  const error = caught as VaultDecryptError;
  expect(error.cause).toBeUndefined();
  return error;
}

function withCiphertext(
  encrypted: EncryptedSecret,
  mutate: (ciphertext: Uint8Array) => void,
): EncryptedSecret {
  const ciphertext = new Uint8Array(encrypted.ciphertext);
  mutate(ciphertext);
  return { ...encrypted, ciphertext };
}

function flipByte(index: number) {
  return (ciphertext: Uint8Array) => {
    const current = ciphertext[index] ?? 0;
    ciphertext[index] = current ^ 0xff;
  };
}

describe('T-001 round-trip and packed layout', () => {
  it('encrypts and decrypts a UTF-8 plaintext string under the active key version', () => {
    const cipher = createAesGcmCipher(createConfig({ 1: randomBytes(32) }));
    const plaintext = 'household API token — with unicode ✓';
    const encrypted = cipher.encrypt(plaintext, CONTEXT);

    expect(encrypted.keyVersion).toBe(1);
    expect(cipher.decrypt(encrypted, CONTEXT)).toBe(plaintext);
  });

  it('packs iv(12) || tag(16) || ciphertext and does not contain plaintext bytes', () => {
    const cipher = createAesGcmCipher(createConfig({ 1: randomBytes(32) }));
    const plaintext = 'super-secret-plaintext-that-must-not-leak-into-ciphertext';
    const plaintextBytes = Buffer.from(plaintext, 'utf8');
    const encrypted = cipher.encrypt(plaintext, CONTEXT);
    const packed = Buffer.from(encrypted.ciphertext);

    expect(encrypted.ciphertext).toBeInstanceOf(Uint8Array);
    expect(packed.length).toBe(12 + 16 + plaintextBytes.length);
    expect(packed.indexOf(plaintextBytes)).toBe(-1);
  });
});

describe('T-002 versioned key selection and rotation', () => {
  it('encrypts with the configured active key version', () => {
    const cipher = createAesGcmCipher(
      createConfig({ 1: randomBytes(32), 2: randomBytes(32) }, '2'),
    );
    const encrypted = cipher.encrypt('secret', CONTEXT);

    expect(encrypted.keyVersion).toBe(2);
    expect(cipher.decrypt(encrypted, CONTEXT)).toBe('secret');
  });

  it('decrypts older ciphertext using its recorded key version after rotation', () => {
    const key1 = randomBytes(32);
    const key2 = randomBytes(32);
    const oldCipher = createAesGcmCipher(createConfig({ 1: key1 }, '1'));
    const newCipher = createAesGcmCipher(createConfig({ 1: key1, 2: key2 }, '2'));
    const oldEncrypted = oldCipher.encrypt('old secret', CONTEXT);
    const newEncrypted = newCipher.encrypt('new secret', CONTEXT);

    expect(oldEncrypted.keyVersion).toBe(1);
    expect(newEncrypted.keyVersion).toBe(2);
    expect(newCipher.decrypt(oldEncrypted, CONTEXT)).toBe('old secret');
    expect(newCipher.decrypt(newEncrypted, CONTEXT)).toBe('new secret');
  });

  it('fails closed when a cipher lacks the envelope key version', () => {
    const key1 = randomBytes(32);
    const key2 = randomBytes(32);
    const oldCipher = createAesGcmCipher(createConfig({ 1: key1 }, '1'));
    const newCipher = createAesGcmCipher(createConfig({ 1: key1, 2: key2 }, '2'));
    const encryptedWithNewKey = newCipher.encrypt('new secret', CONTEXT);

    const error = decryptError(() => oldCipher.decrypt(encryptedWithNewKey, CONTEXT));
    expect(error.name).toBe('VaultDecryptError');
  });
});

describe('T-003 tamper, truncation, context, and key-version changes fail closed', () => {
  const plaintext = 'secret-token-value-for-failure-tests';

  it('rejects a tampered ciphertext body byte', () => {
    const cipher = createAesGcmCipher(createConfig({ 1: randomBytes(32) }));
    const encrypted = cipher.encrypt(plaintext, CONTEXT);
    const tampered = withCiphertext(
      encrypted,
      flipByte(encrypted.ciphertext.length - 1),
    );

    const error = decryptError(() => cipher.decrypt(tampered, CONTEXT));
    expect(error.name).toBe('VaultDecryptError');
  });

  it('rejects a tampered auth tag byte', () => {
    const cipher = createAesGcmCipher(createConfig({ 1: randomBytes(32) }));
    const encrypted = cipher.encrypt(plaintext, CONTEXT);
    const tampered = withCiphertext(encrypted, flipByte(20));

    const error = decryptError(() => cipher.decrypt(tampered, CONTEXT));
    expect(error.name).toBe('VaultDecryptError');
  });

  it('rejects a tampered IV byte', () => {
    const cipher = createAesGcmCipher(createConfig({ 1: randomBytes(32) }));
    const encrypted = cipher.encrypt(plaintext, CONTEXT);
    const tampered = withCiphertext(encrypted, flipByte(5));

    const error = decryptError(() => cipher.decrypt(tampered, CONTEXT));
    expect(error.name).toBe('VaultDecryptError');
  });

  it.each([0, 12, 27])('rejects a truncated packed blob of %i bytes', (length) => {
    const cipher = createAesGcmCipher(createConfig({ 1: randomBytes(32) }));
    const encrypted = cipher.encrypt(plaintext, CONTEXT);
    const truncated: EncryptedSecret = {
      ...encrypted,
      ciphertext: new Uint8Array(encrypted.ciphertext.slice(0, length)),
    };

    const error = decryptError(() => cipher.decrypt(truncated, CONTEXT));
    expect(error.name).toBe('VaultDecryptError');
  });

  it('rejects an unknown key version', () => {
    const cipher = createAesGcmCipher(createConfig({ 1: randomBytes(32) }));
    const encrypted = cipher.encrypt(plaintext, CONTEXT);

    const error = decryptError(() => cipher.decrypt({ ...encrypted, keyVersion: 99 }, CONTEXT));
    expect(error.name).toBe('VaultDecryptError');
  });

  it('rejects a changed keyVersion even when both versions are configured', () => {
    const cipher = createAesGcmCipher(
      createConfig({ 1: randomBytes(32), 2: randomBytes(32) }, '1'),
    );
    const encrypted = cipher.encrypt(plaintext, CONTEXT);
    expect(encrypted.keyVersion).toBe(1);

    const error = decryptError(() => cipher.decrypt({ ...encrypted, keyVersion: 2 }, CONTEXT));
    expect(error.name).toBe('VaultDecryptError');
  });

  it.each([
    { field: 'householdId', changed: { ...CONTEXT, householdId: 'household-2' } },
    { field: 'modId', changed: { ...CONTEXT, modId: 'mod-2' } },
    { field: 'name', changed: { ...CONTEXT, name: 'other-secret-name' } },
  ])('rejects a changed $field context', ({ changed }) => {
    const cipher = createAesGcmCipher(createConfig({ 1: randomBytes(32) }));
    const encrypted = cipher.encrypt(plaintext, CONTEXT);

    const error = decryptError(() => cipher.decrypt(encrypted, changed));
    expect(error.name).toBe('VaultDecryptError');
  });
});

describe('T-004 fresh IV per encryption', () => {
  it('produces distinct ciphertexts and IVs for the same plaintext that both decrypt', () => {
    const cipher = createAesGcmCipher(createConfig({ 1: randomBytes(32) }));
    const plaintext = 'same plaintext encrypted twice';
    const first = cipher.encrypt(plaintext, CONTEXT);
    const second = cipher.encrypt(plaintext, CONTEXT);
    const firstBytes = Buffer.from(first.ciphertext);
    const secondBytes = Buffer.from(second.ciphertext);

    expect(firstBytes.equals(secondBytes)).toBe(false);
    expect(firstBytes.subarray(0, 12).equals(secondBytes.subarray(0, 12))).toBe(false);
    expect(cipher.decrypt(first, CONTEXT)).toBe(plaintext);
    expect(cipher.decrypt(second, CONTEXT)).toBe(plaintext);
  });
});
