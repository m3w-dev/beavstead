import { randomBytes, randomUUID } from 'node:crypto';
import type postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createBrokerSecretResolver,
  createVaultWriter,
} from '../../../src/features/vault';
import type { VaultScope } from '../../../src/features/vault';
import { readVaultKeyConfig } from '../../../src/features/vault/config';
import type { VaultKeyConfig } from '../../../src/features/vault/config';
import {
  runMigrateCli,
  startPostgresCluster,
  withSql,
} from '../../platform/db/test-support';
import type { PostgresCluster } from '../../platform/db/test-support';

const enabled = process.env.BEAVSTEAD_TEST_PG === '1';

interface SecretRow {
  household_id: string;
  mod_id: string;
  name: string;
  ciphertext: Uint8Array;
  key_version: number;
}

let cluster: PostgresCluster | undefined;

function db(): PostgresCluster {
  if (cluster === undefined) {
    throw new Error('Postgres test cluster was not started');
  }
  return cluster;
}

function vaultKeyConfig(
  keysByVersion: Record<number, Buffer>,
  activeVersion: number,
): VaultKeyConfig {
  const envKeys: Record<string, string> = {};
  for (const [version, key] of Object.entries(keysByVersion)) {
    envKeys[version] = key.toString('base64');
  }

  return readVaultKeyConfig({
    NODE_ENV: 'test',
    VAULT_KEYS: JSON.stringify(envKeys),
    VAULT_ACTIVE_KEY_VERSION: String(activeVersion),
  });
}

async function selectSecrets(sql: postgres.Sql): Promise<SecretRow[]> {
  const rows = await sql<SecretRow[]>`
    select household_id::text as household_id, mod_id, name, ciphertext, key_version
    from secrets
    order by name
  `;
  return rows;
}

async function withMigratedDatabase(
  fn: (sql: postgres.Sql, householdId: string) => Promise<void>,
): Promise<void> {
  const databaseUrl = await db().createDatabase();
  const migrated = runMigrateCli(databaseUrl);
  expect(migrated.status, migrated.stderr).toBe(0);

  await withSql(databaseUrl, async (sql) => {
    const rows = await sql<{ id: string }[]>`select id from households limit 1`;
    const householdId = rows[0]?.id;
    if (householdId === undefined) {
      throw new Error('seeded household is missing');
    }
    await fn(sql, householdId);
  });
}

function requireRow(row: SecretRow | undefined): SecretRow {
  if (row === undefined) {
    throw new Error('expected a persisted secret row');
  }
  return row;
}

describe.skipIf(!enabled)('vault secret store and resolver (integration)', () => {
  beforeAll(async () => {
    cluster = await startPostgresCluster();
  }, 60_000);

  afterAll(async () => {
    await cluster?.stop();
  }, 30_000);

  it(
    'T-007 writes scoped ciphertext metadata and resolves exact plaintext',
    async () => {
      await withMigratedDatabase(async (sql, householdId) => {
        const keyConfig = vaultKeyConfig({ 1: randomBytes(32) }, 1);
        const writer = createVaultWriter({ sql, keyConfig });
        const resolver = createBrokerSecretResolver({ sql, keyConfig });
        const scope: VaultScope = { householdId, modId: 'mod-a' };
        const value = 'sk-live-plaintext-value-9876543210';

        const metadata = await writer.write({ ...scope, name: 'api-key', value });
        expect(metadata.name).toBe('api-key');
        expect(metadata.keyVersion).toBe(1);
        expect(metadata.updatedAt).toBeInstanceOf(Date);
        expect(await resolver.resolve(scope, 'api-key')).toBe(value);

        const rows = await selectSecrets(sql);
        expect(rows).toHaveLength(1);
        const row = requireRow(rows[0]);
        expect(row.household_id).toBe(householdId);
        expect(row.mod_id).toBe('mod-a');
        expect(row.name).toBe('api-key');
        expect(row.key_version).toBe(1);

        const ciphertext = Buffer.from(row.ciphertext);
        const plaintext = Buffer.from(value, 'utf8');
        expect(ciphertext.equals(plaintext)).toBe(false);
        expect(ciphertext.indexOf(plaintext)).toBe(-1);
      });
    },
    30_000,
  );

  it(
    'T-007 returns null for absent secrets and isolates scopes',
    async () => {
      await withMigratedDatabase(async (sql, householdId) => {
        const keyConfig = vaultKeyConfig({ 1: randomBytes(32) }, 1);
        const writer = createVaultWriter({ sql, keyConfig });
        const resolver = createBrokerSecretResolver({ sql, keyConfig });
        const scope: VaultScope = { householdId, modId: 'mod-a' };

        expect(await resolver.resolve(scope, 'missing')).toBeNull();

        await writer.write({ ...scope, name: 'shared-name', value: 'mod-a-value' });

        const otherMod: VaultScope = { householdId, modId: 'mod-b' };
        expect(await resolver.resolve(otherMod, 'shared-name')).toBeNull();
        expect(await writer.list(otherMod)).toEqual([]);

        const unknownHousehold: VaultScope = {
          householdId: randomUUID(),
          modId: 'mod-a',
        };
        expect(await resolver.resolve(unknownHousehold, 'shared-name')).toBeNull();
        expect(await writer.list(unknownHousehold)).toEqual([]);
      });
    },
    30_000,
  );

  it(
    'T-007 upserts an existing secret in place with fresh ciphertext and key version',
    async () => {
      await withMigratedDatabase(async (sql, householdId) => {
        const key1 = randomBytes(32);
        const key2 = randomBytes(32);
        const keyConfigV1 = vaultKeyConfig({ 1: key1, 2: key2 }, 1);
        const keyConfigV2 = vaultKeyConfig({ 1: key1, 2: key2 }, 2);
        const writerV1 = createVaultWriter({ sql, keyConfig: keyConfigV1 });
        const writerV2 = createVaultWriter({ sql, keyConfig: keyConfigV2 });
        const resolverV2 = createBrokerSecretResolver({ sql, keyConfig: keyConfigV2 });
        const scope: VaultScope = { householdId, modId: 'mod-a' };

        await writerV1.write({
          ...scope,
          name: 'rotating-key',
          value: 'first-secret-value',
        });
        const before = await selectSecrets(sql);
        expect(before).toHaveLength(1);
        expect(requireRow(before[0]).key_version).toBe(1);

        const metadata = await writerV2.write({
          ...scope,
          name: 'rotating-key',
          value: 'second-secret-value',
        });
        expect(metadata.keyVersion).toBe(2);

        const after = await selectSecrets(sql);
        expect(after).toHaveLength(1);
        const beforeRow = requireRow(before[0]);
        const afterRow = requireRow(after[0]);
        expect(afterRow.household_id).toBe(householdId);
        expect(afterRow.mod_id).toBe('mod-a');
        expect(afterRow.name).toBe('rotating-key');
        expect(afterRow.key_version).toBe(2);
        expect(
          Buffer.from(afterRow.ciphertext).equals(Buffer.from(beforeRow.ciphertext)),
        ).toBe(false);
        expect(
          Buffer.from(afterRow.ciphertext).indexOf(Buffer.from('second-secret-value', 'utf8')),
        ).toBe(-1);
        expect(await resolverV2.resolve(scope, 'rotating-key')).toBe('second-secret-value');
      });
    },
    30_000,
  );

  it(
    'T-007 resolves legacy secrets after rotation and writes new ones with the active version',
    async () => {
      await withMigratedDatabase(async (sql, householdId) => {
        const scope: VaultScope = { householdId, modId: 'mod-a' };
        const key1 = randomBytes(32);
        const key2 = randomBytes(32);
        const writerV1 = createVaultWriter({
          sql,
          keyConfig: vaultKeyConfig({ 1: key1 }, 1),
        });
        await writerV1.write({
          ...scope,
          name: 'legacy-secret',
          value: 'legacy-plaintext',
        });

        const keyConfigV2 = vaultKeyConfig({ 1: key1, 2: key2 }, 2);
        const writerV2 = createVaultWriter({ sql, keyConfig: keyConfigV2 });
        const resolverV2 = createBrokerSecretResolver({ sql, keyConfig: keyConfigV2 });

        expect(await resolverV2.resolve(scope, 'legacy-secret')).toBe('legacy-plaintext');

        const metadata = await writerV2.write({
          ...scope,
          name: 'fresh-secret',
          value: 'fresh-plaintext',
        });
        expect(metadata.keyVersion).toBe(2);

        const rows = await selectSecrets(sql);
        expect(
          rows.map((row) => ({ name: row.name, key_version: row.key_version })),
        ).toEqual([
          { name: 'fresh-secret', key_version: 2 },
          { name: 'legacy-secret', key_version: 1 },
        ]);

        expect(await resolverV2.resolve(scope, 'legacy-secret')).toBe('legacy-plaintext');
        expect(await resolverV2.resolve(scope, 'fresh-secret')).toBe('fresh-plaintext');
      });
    },
    30_000,
  );
});
