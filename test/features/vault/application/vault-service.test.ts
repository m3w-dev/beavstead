import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { readVaultKeyConfig } from '../../../../src/features/vault/config';
import { createAesGcmCipher } from '../../../../src/features/vault/data/crypto/aes-gcm-cipher';
import type {
  SecretMetadata,
  SecretStore,
  StoredSecret,
  VaultScope,
} from '../../../../src/features/vault/application/ports';
import { createVaultWriter } from '../../../../src/features/vault/application/vault-service';

const SCOPE: VaultScope = { householdId: 'household-1', modId: 'mod-1' };
const PLAINTEXT = 'sk-super-secret-plaintext-1234567890';

interface FakeEntry {
  readonly scope: VaultScope;
  readonly name: string;
  readonly stored: StoredSecret;
  readonly updatedAt: Date;
}

function createFakeStore(): {
  store: SecretStore;
  storedAt: (scope: VaultScope, name: string) => StoredSecret | undefined;
} {
  const entries = new Map<string, FakeEntry>();
  let tick = 0;

  const keyOf = (scope: VaultScope, name: string): string =>
    `${scope.householdId}\u0000${scope.modId}\u0000${name}`;

  const toMetadata = (entry: FakeEntry): SecretMetadata => ({
    name: entry.name,
    keyVersion: entry.stored.keyVersion,
    updatedAt: entry.updatedAt,
  });

  const store: SecretStore = {
    async upsertSecret(scope, name, secret): Promise<SecretMetadata> {
      const entry: FakeEntry = {
        scope: { ...scope },
        name,
        stored: {
          ciphertext: new Uint8Array(secret.ciphertext),
          keyVersion: secret.keyVersion,
        },
        updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, tick)),
      };
      tick += 1;
      entries.set(keyOf(scope, name), entry);
      return toMetadata(entry);
    },

    async findSecret(scope, name): Promise<StoredSecret | null> {
      const entry = entries.get(keyOf(scope, name));
      if (entry === undefined) {
        return null;
      }
      return {
        ciphertext: new Uint8Array(entry.stored.ciphertext),
        keyVersion: entry.stored.keyVersion,
      };
    },

    async listSecrets(scope): Promise<readonly SecretMetadata[]> {
      return [...entries.values()]
        .filter(
          (entry) =>
            entry.scope.householdId === scope.householdId &&
            entry.scope.modId === scope.modId,
        )
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(toMetadata);
    },

    async deleteSecret(scope, name): Promise<boolean> {
      return entries.delete(keyOf(scope, name));
    },
  };

  return {
    store,
    storedAt: (scope, name) => entries.get(keyOf(scope, name))?.stored,
  };
}

function createWriter(activeVersion = 2) {
  const key1 = randomBytes(32);
  const key2 = randomBytes(32);
  const keyConfig = readVaultKeyConfig({
    NODE_ENV: 'test',
    VAULT_KEYS: JSON.stringify({
      '1': key1.toString('base64'),
      '2': key2.toString('base64'),
    }),
    VAULT_ACTIVE_KEY_VERSION: String(activeVersion),
  });
  const cipher = createAesGcmCipher(keyConfig);
  const fake = createFakeStore();
  const writer = createVaultWriter({ store: fake.store, cipher });

  return { writer, cipher, keyConfig, ...fake };
}

describe('T-006 vault writer write-only API', () => {
  it('write returns metadata with exactly name, keyVersion, and a Date updatedAt', async () => {
    const { writer } = createWriter();

    const metadata = await writer.write({
      ...SCOPE,
      name: 'api-key',
      value: PLAINTEXT,
    });

    expect(Object.keys(metadata).sort()).toEqual(['keyVersion', 'name', 'updatedAt']);
    expect(metadata.name).toBe('api-key');
    expect(metadata.keyVersion).toBe(2);
    expect(metadata.updatedAt).toBeInstanceOf(Date);
    expect(metadata).not.toHaveProperty('value');
    expect(metadata).not.toHaveProperty('ciphertext');
    expect(metadata).not.toHaveProperty('plaintext');
    expect(JSON.stringify(metadata)).not.toContain(PLAINTEXT);
  });

  it('stores ciphertext encrypted under the active key version, not plaintext', async () => {
    const { writer, cipher, keyConfig, storedAt } = createWriter();
    const plaintextBytes = Buffer.from(PLAINTEXT, 'utf8');

    await writer.write({ ...SCOPE, name: 'api-key', value: PLAINTEXT });

    const stored = storedAt(SCOPE, 'api-key');
    if (stored === undefined) {
      throw new Error('expected the fake store to hold the written secret');
    }
    expect(stored.keyVersion).toBe(keyConfig.activeVersion);
    expect(stored.ciphertext).toBeInstanceOf(Uint8Array);

    const packed = Buffer.from(
      stored.ciphertext.buffer,
      stored.ciphertext.byteOffset,
      stored.ciphertext.byteLength,
    );
    expect(packed.equals(plaintextBytes)).toBe(false);
    expect(packed.indexOf(plaintextBytes)).toBe(-1);
    expect(
      cipher.decrypt(
        { ciphertext: stored.ciphertext, keyVersion: stored.keyVersion },
        { ...SCOPE, name: 'api-key' },
      ),
    ).toBe(PLAINTEXT);
  });

  it('list returns metadata only and no secret material', async () => {
    const { writer } = createWriter();

    await writer.write({ ...SCOPE, name: 'zeta', value: 'zeta-secret-value' });
    await writer.write({ ...SCOPE, name: 'alpha', value: 'alpha-secret-value' });

    const listed = await writer.list(SCOPE);

    expect(listed.map((item) => item.name)).toEqual(['alpha', 'zeta']);
    for (const item of listed) {
      expect(Object.keys(item).sort()).toEqual(['keyVersion', 'name', 'updatedAt']);
      expect(item.keyVersion).toBe(2);
      expect(item.updatedAt).toBeInstanceOf(Date);
      expect(item).not.toHaveProperty('value');
      expect(item).not.toHaveProperty('ciphertext');
    }
    const serialized = JSON.stringify(listed);
    expect(serialized).not.toContain('zeta-secret-value');
    expect(serialized).not.toContain('alpha-secret-value');
  });

  it('remove returns a boolean and removes only the scoped secret', async () => {
    const { writer } = createWriter();
    await writer.write({ ...SCOPE, name: 'api-key', value: PLAINTEXT });

    expect(await writer.remove(SCOPE, 'api-key')).toBe(true);
    expect(await writer.remove(SCOPE, 'api-key')).toBe(false);
    expect(await writer.list(SCOPE)).toEqual([]);
  });

  it('exposes only write, list, and remove with no read or decryption method', () => {
    const { writer } = createWriter();

    expect(Object.keys(writer).sort()).toEqual(['list', 'remove', 'write']);
    expect(typeof writer.write).toBe('function');
    expect(typeof writer.list).toBe('function');
    expect(typeof writer.remove).toBe('function');
    expect(writer).not.toHaveProperty('read');
    expect(writer).not.toHaveProperty('get');
    expect(writer).not.toHaveProperty('find');
    expect(writer).not.toHaveProperty('findSecret');
    expect(writer).not.toHaveProperty('decrypt');
  });
});
