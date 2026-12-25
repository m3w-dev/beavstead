import type postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEgressBroker } from '../../../../../src/features/egress/application/broker';
import type { EgressPrincipal } from '../../../../../src/features/egress/application/ports';
import { createManifestAllowlistPolicy } from '../../../../../src/features/egress/data/postgres/manifest-allowlist-policy';
import {
  runMigrateCli,
  startPostgresCluster,
  withSql,
} from '../../../../platform/db/test-support';
import type { PostgresCluster } from '../../../../platform/db/test-support';
import {
  PUBLIC_ADDRESS,
  createFakeResolver,
  createFakeSecrets,
  createFakeTransport,
  createRecordingLogger,
  hopResponse,
} from '../../support/broker-fakes';
import { expectEgressErrorAsync } from '../../support/egress-error';

const enabled = process.env.BEAVSTEAD_TEST_PG === '1';

let cluster: PostgresCluster | undefined;

function db(): PostgresCluster {
  if (cluster === undefined) {
    throw new Error('Postgres test cluster was not started');
  }
  return cluster;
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

async function insertInstallation(
  sql: postgres.Sql,
  input: {
    readonly householdId: string;
    readonly modId: string;
    readonly manifest: unknown;
    readonly enabled?: boolean;
  },
): Promise<void> {
  await sql`
    insert into mod_installations (household_id, mod_id, version, manifest, enabled)
    values (
      ${input.householdId},
      ${input.modId},
      '1.0.0',
      ${JSON.stringify(input.manifest)}::jsonb,
      ${input.enabled ?? true}
    )
  `;
}

function modPrincipal(householdId: string, modId: string): EgressPrincipal {
  return { kind: 'mod', householdId, modId };
}

describe.skipIf(!enabled)('T-020 manifest allowlist policy (integration)', () => {
  beforeAll(async () => {
    cluster = await startPostgresCluster();
  }, 60_000);

  afterAll(async () => {
    await cluster?.stop();
  }, 30_000);

  it(
    'normalizes manifest egress origins and denies empty or non-object manifests',
    async () => {
      await withMigratedDatabase(async (sql, householdId) => {
        const installs: ReadonlyArray<readonly [string, unknown]> = [
          [
            'mod-egress',
            {
              egress: ['https://API.Good.COM/', 'https://api.example.com:443/'],
            },
          ],
          ['mod-no-egress', { name: 'no-egress' }],
          ['mod-empty-manifest', {}],
          ['mod-array-manifest', []],
          ['mod-null-manifest', null],
        ];
        for (const [modId, manifest] of installs) {
          await insertInstallation(sql, { householdId, modId, manifest });
        }

        const policy = createManifestAllowlistPolicy(sql);

        await expect(
          policy.allowedOrigins(modPrincipal(householdId, 'mod-egress')),
        ).resolves.toEqual(['https://api.good.com', 'https://api.example.com']);
        for (const modId of [
          'mod-no-egress',
          'mod-empty-manifest',
          'mod-array-manifest',
          'mod-null-manifest',
        ]) {
          await expect(
            policy.allowedOrigins(modPrincipal(householdId, modId)),
          ).resolves.toEqual([]);
        }
        await expect(
          policy.allowedOrigins({ kind: 'core', name: 'email' }),
        ).resolves.toEqual([]);
      });
    },
    30_000,
  );

  it(
    'denies missing, disabled, and other-household installations',
    async () => {
      await withMigratedDatabase(async (sql, householdId) => {
        await insertInstallation(sql, {
          householdId,
          modId: 'mod-egress',
          manifest: { egress: ['https://allowed.test'] },
        });
        await insertInstallation(sql, {
          householdId,
          modId: 'mod-disabled',
          manifest: { egress: ['https://allowed.test'] },
          enabled: false,
        });
        const policy = createManifestAllowlistPolicy(sql);

        await expect(
          policy.allowedOrigins(modPrincipal(householdId, 'mod-missing')),
        ).resolves.toEqual([]);
        await expect(
          policy.allowedOrigins(modPrincipal(householdId, 'mod-disabled')),
        ).resolves.toEqual([]);
        await expect(
          policy.allowedOrigins(
            modPrincipal('00000000-0000-0000-0000-000000000000', 'mod-egress'),
          ),
        ).resolves.toEqual([]);
      });
    },
    30_000,
  );

  it(
    'rejects wildcard, non-https, and non-array egress manifests',
    async () => {
      await withMigratedDatabase(async (sql, householdId) => {
        const invalidManifests: ReadonlyArray<readonly [string, unknown]> = [
          ['mod-wildcard', { egress: ['https://*.evil.test'] }],
          ['mod-non-https', { egress: ['http://insecure.test'] }],
          ['mod-non-array', { egress: 'https://allowed.test' }],
          [
            'mod-mixed',
            { egress: ['https://allowed.test', 'https://*.evil.test'] },
          ],
        ];
        for (const [modId, manifest] of invalidManifests) {
          await insertInstallation(sql, { householdId, modId, manifest });
        }
        const policy = createManifestAllowlistPolicy(sql);

        for (const [modId] of invalidManifests) {
          await expectEgressErrorAsync(
            () => policy.allowedOrigins(modPrincipal(householdId, modId)),
            'INVALID_ALLOWLIST_ENTRY',
          );
        }
      });
    },
    30_000,
  );

  it(
    'wires the manifest policy into the broker for allow and deny decisions',
    async () => {
      await withMigratedDatabase(async (sql, householdId) => {
        await insertInstallation(sql, {
          householdId,
          modId: 'mod-allowed',
          manifest: { egress: ['https://allowed.test'] },
        });
        await insertInstallation(sql, {
          householdId,
          modId: 'mod-disabled',
          manifest: { egress: ['https://allowed.test'] },
          enabled: false,
        });

        const resolver = createFakeResolver([PUBLIC_ADDRESS]);
        const transport = createFakeTransport();
        transport.setHandler(() => hopResponse({ status: 200, body: ['ok'] }));
        const broker = createEgressBroker({
          resolver,
          transport,
          allowlist: createManifestAllowlistPolicy(sql),
          secrets: createFakeSecrets(),
          logger: createRecordingLogger(),
        });

        const response = await broker.send({
          principal: modPrincipal(householdId, 'mod-allowed'),
          method: 'GET',
          url: 'https://allowed.test/resource',
        });
        expect(response.status).toBe(200);
        expect(transport.requests).toHaveLength(1);
        expect(resolver.hostnames).toEqual(['allowed.test']);

        const denied: ReadonlyArray<readonly [string, string]> = [
          ['mod-allowed', 'https://absent.test/resource'],
          ['mod-disabled', 'https://allowed.test/resource'],
          ['mod-missing', 'https://allowed.test/resource'],
        ];
        for (const [modId, url] of denied) {
          await expectEgressErrorAsync(
            () =>
              broker.send({
                principal: modPrincipal(householdId, modId),
                method: 'GET',
                url,
              }),
            'HOST_NOT_ALLOWED',
          );
        }
        expect(transport.requests).toHaveLength(1);
        expect(resolver.hostnames).toEqual(['allowed.test']);
      });
    },
    30_000,
  );
});
