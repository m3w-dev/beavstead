import type postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrateCli, startPostgresCluster, withSql } from './test-support';
import type { PostgresCluster } from './test-support';

const enabled = process.env.BEAVSTEAD_TEST_PG === '1';

let cluster: PostgresCluster | undefined;

function db(): PostgresCluster {
  if (cluster === undefined) {
    throw new Error('Postgres test cluster was not started');
  }
  return cluster;
}

async function freshMigratedHousehold(): Promise<{ databaseUrl: string; householdId: string }> {
  const databaseUrl = await db().createDatabase();
  const migrated = runMigrateCli(databaseUrl);
  expect(migrated.status, migrated.stderr).toBe(0);

  const householdId = await withSql(databaseUrl, async (sql) => {
    const rows = await sql<{ id: string }[]>`select id from households limit 1`;
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('seeded household is missing');
    return id;
  });

  return { databaseUrl, householdId };
}

async function insertId(
  databaseUrl: string,
  insert: (sql: postgres.Sql) => Promise<{ id: string }[]>,
): Promise<string> {
  return withSql(databaseUrl, async (sql) => {
    const rows = await insert(sql);
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('expected inserted row to return an id');
    return id;
  });
}

async function createUser(databaseUrl: string, householdId: string, email: string): Promise<string> {
  return insertId(databaseUrl, (sql) => sql<{ id: string }[]>`
    insert into users (household_id, email, display_name, role)
    values (${householdId}, ${email}, 'Test User', 'member')
    returning id
  `);
}

async function createInstallation(
  databaseUrl: string,
  householdId: string,
  modId: string,
): Promise<string> {
  return insertId(databaseUrl, (sql) => sql<{ id: string }[]>`
    insert into mod_installations (household_id, mod_id, version)
    values (${householdId}, ${modId}, '1.0.0')
    returning id
  `);
}

async function expectConstraintViolation(
  databaseUrl: string,
  run: (sql: postgres.Sql) => Promise<unknown>,
  code: string,
  constraint: string,
): Promise<void> {
  let caught: unknown;
  try {
    await withSql(databaseUrl, async (sql) => {
      await run(sql);
    });
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(Error);
  const error = caught as { code?: string; constraint_name?: string };
  expect(error.code).toBe(code);
  expect(error.constraint_name).toBe(constraint);
}

describe.skipIf(!enabled)('schema constraints (integration)', () => {
  beforeAll(async () => {
    cluster = await startPostgresCluster();
  }, 60_000);

  afterAll(async () => {
    await cluster?.stop();
  }, 30_000);

  it(
    'T-001 rejects a users role outside the allowed set',
    async () => {
      const { databaseUrl, householdId } = await freshMigratedHousehold();

      await expectConstraintViolation(
        databaseUrl,
        (sql) => sql`
          insert into users (household_id, email, display_name, role)
          values (${householdId}, 'role@example.com', 'Bad Role', 'owner')
        `,
        '23514',
        'users_role_check',
      );
    },
    30_000,
  );

  it(
    'T-002 rejects a sessions kind outside the allowed set',
    async () => {
      const { databaseUrl, householdId } = await freshMigratedHousehold();
      const userId = await createUser(databaseUrl, householdId, 'session-kind@example.com');

      await expectConstraintViolation(
        databaseUrl,
        (sql) => sql`
          insert into sessions (household_id, user_id, token_hash, kind, expires_at)
          values (
            ${householdId},
            ${userId},
            'kind-token',
            'temporary',
            now() + interval '1 hour'
          )
        `,
        '23514',
        'sessions_kind_check',
      );
    },
    30_000,
  );

  it(
    'T-003 rejects a jobs status outside the allowed set',
    async () => {
      const { databaseUrl, householdId } = await freshMigratedHousehold();

      await expectConstraintViolation(
        databaseUrl,
        (sql) => sql`
          insert into jobs (household_id, mod_id, kind, status)
          values (${householdId}, 'example-mod', 'sync', 'queued')
        `,
        '23514',
        'jobs_status_check',
      );
    },
    30_000,
  );

  it(
    'T-004 rejects a duplicate sessions token hash',
    async () => {
      const { databaseUrl, householdId } = await freshMigratedHousehold();
      const userId = await createUser(databaseUrl, householdId, 'session-token@example.com');

      const insertSession = (sql: postgres.Sql) => sql`
        insert into sessions (household_id, user_id, token_hash, kind, expires_at)
        values (
          ${householdId},
          ${userId},
          'duplicate-session-token',
          'personal',
          now() + interval '1 hour'
        )
      `;

      await withSql(databaseUrl, async (sql) => {
        await insertSession(sql);
      });

      await expectConstraintViolation(
        databaseUrl,
        insertSession,
        '23505',
        'sessions_token_hash_key',
      );
    },
    30_000,
  );

  it(
    'T-005 rejects a duplicate invites token hash',
    async () => {
      const { databaseUrl, householdId } = await freshMigratedHousehold();

      const insertInvite = (sql: postgres.Sql, email: string) => sql`
        insert into invites (household_id, email, role, token_hash, expires_at)
        values (
          ${householdId},
          ${email},
          'member',
          'duplicate-invite-token',
          now() + interval '1 hour'
        )
      `;

      await withSql(databaseUrl, async (sql) => {
        await insertInvite(sql, 'invite-first@example.com');
      });

      await expectConstraintViolation(
        databaseUrl,
        (sql) => insertInvite(sql, 'invite-second@example.com'),
        '23505',
        'invites_token_hash_key',
      );
    },
    30_000,
  );

  it(
    'T-006 rejects a duplicate mod installation for the same household',
    async () => {
      const { databaseUrl, householdId } = await freshMigratedHousehold();
      await createInstallation(databaseUrl, householdId, 'installation-mod');

      await expectConstraintViolation(
        databaseUrl,
        (sql) => sql`
          insert into mod_installations (household_id, mod_id, version)
          values (${householdId}, 'installation-mod', '2.0.0')
        `,
        '23505',
        'mod_installations_household_mod_key',
      );
    },
    30_000,
  );

  it(
    'T-007 rejects a duplicate capability grant for an installation',
    async () => {
      const { databaseUrl, householdId } = await freshMigratedHousehold();
      const installationId = await createInstallation(databaseUrl, householdId, 'grant-mod');

      const insertGrant = (sql: postgres.Sql) => sql`
        insert into mod_grants (installation_id, capability)
        values (${installationId}, 'storage.read')
      `;

      await withSql(databaseUrl, async (sql) => {
        await insertGrant(sql);
      });

      await expectConstraintViolation(
        databaseUrl,
        insertGrant,
        '23505',
        'mod_grants_installation_capability_key',
      );
    },
    30_000,
  );

  it(
    'T-008 rejects a duplicate secret name for the same household mod',
    async () => {
      const { databaseUrl, householdId } = await freshMigratedHousehold();

      const insertSecret = (sql: postgres.Sql) => sql`
        insert into secrets (household_id, mod_id, name, ciphertext, key_version)
        values (
          ${householdId},
          'secret-mod',
          'api-key',
          decode('00', 'hex'),
          1
        )
      `;

      await withSql(databaseUrl, async (sql) => {
        await insertSecret(sql);
      });

      await expectConstraintViolation(
        databaseUrl,
        insertSecret,
        '23505',
        'secrets_household_mod_name_key',
      );
    },
    30_000,
  );
});
