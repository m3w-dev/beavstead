import { readdirSync } from 'node:fs';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATION_LOCK_KEY } from '../../../src/platform/db/migrations';
import { repoRoot, runMigrateCli, startPostgresCluster, withSql } from './test-support';
import type { PostgresCluster } from './test-support';

const enabled = process.env.BEAVSTEAD_TEST_PG === '1';

const EXPECTED_PUBLIC_TABLES = [
  'accounts',
  'audit_log',
  'core_migrations',
  'households',
  'invites',
  'jobs',
  'mod_grants',
  'mod_installations',
  'mod_migrations',
  'secrets',
  'sessions',
  'users',
  'verifications',
] as const;

let cluster: PostgresCluster | undefined;

function db(): PostgresCluster {
  if (cluster === undefined) {
    throw new Error('Postgres test cluster was not started');
  }
  return cluster;
}

function migrationFiles(): string[] {
  return readdirSync(path.join(repoRoot, 'src/platform/db/migrations'))
    .filter((name) => name.endsWith('.sql'))
    .sort();
}

async function publicTableNames(databaseUrl: string): Promise<string[]> {
  return withSql(databaseUrl, async (sql) => {
    const rows = await sql<{ table_name: string }[]>`
      select table_name
      from information_schema.tables
      where table_schema = 'public' and table_type = 'BASE TABLE'
      order by table_name
    `;
    return rows.map((row) => row.table_name);
  });
}

async function coreMigrationRows(
  databaseUrl: string,
): Promise<{ name: string; checksum: string }[]> {
  return withSql(databaseUrl, async (sql) => {
    const rows = await sql<{ name: string; checksum: string }[]>`
      select name, checksum from core_migrations order by name
    `;
    return rows.map((row) => ({ name: row.name, checksum: row.checksum }));
  });
}

async function householdCount(databaseUrl: string): Promise<number> {
  return withSql(databaseUrl, async (sql) => {
    const rows = await sql<{ count: number }[]>`
      select count(*)::int as count from households
    `;
    return rows[0]?.count ?? -1;
  });
}

async function relationExists(databaseUrl: string, name: string): Promise<boolean> {
  return withSql(databaseUrl, async (sql) => {
    const rows = await sql<{ present: boolean }[]>`
      select to_regclass(${name}) is not null as present
    `;
    return rows[0]?.present === true;
  });
}

interface ColumnContract {
  readonly dataType: string;
  readonly nullable: boolean;
  readonly hasDefault: boolean;
}

/** Column contracts for one public table, keyed by column name. */
async function columnContracts(
  databaseUrl: string,
  table: string,
): Promise<Record<string, ColumnContract>> {
  return withSql(databaseUrl, async (sql) => {
    const rows = await sql<
      {
        column_name: string;
        data_type: string;
        is_nullable: 'YES' | 'NO';
        column_default: string | null;
      }[]
    >`
      select column_name, data_type, is_nullable, column_default
      from information_schema.columns
      where table_schema = 'public' and table_name = ${table}
      order by column_name
    `;

    return Object.fromEntries(
      rows.map((row) => [
        row.column_name,
        {
          dataType: row.data_type,
          nullable: row.is_nullable === 'YES',
          hasDefault: row.column_default !== null,
        },
      ]),
    );
  });
}

describe.skipIf(!enabled)('migration runner (integration)', () => {
  beforeAll(async () => {
    cluster = await startPostgresCluster();
  }, 60_000);

  afterAll(async () => {
    await cluster?.stop();
  }, 30_000);

  it(
    'T-004 applies the full schema to a fresh database',
    async () => {
      const databaseUrl = await db().createDatabase();

      const result = runMigrateCli(databaseUrl);
      expect(result.status, result.stderr).toBe(0);

      expect(await publicTableNames(databaseUrl)).toEqual([...EXPECTED_PUBLIC_TABLES]);
      expect(await householdCount(databaseUrl)).toBe(1);

      const files = migrationFiles();
      const rows = await coreMigrationRows(databaseUrl);
      expect(rows.map((row) => row.name)).toEqual(files);
      expect(rows).toHaveLength(files.length);
    },
    30_000,
  );

  it(
    'T-B3-01b provides the columns migration 0003 must guarantee',
    async () => {
      const databaseUrl = await db().createDatabase();

      const migrated = runMigrateCli(databaseUrl);
      expect(migrated.status, migrated.stderr).toBe(0);

      const accounts = await columnContracts(databaseUrl, 'accounts');
      expect(Object.keys(accounts)).toEqual(
        expect.arrayContaining([
          'id',
          'account_id',
          'provider_id',
          'user_id',
          'access_token',
          'refresh_token',
          'id_token',
          'access_token_expires_at',
          'refresh_token_expires_at',
          'scope',
          'password',
          'created_at',
          'updated_at',
        ]),
      );
      expect(accounts).toMatchObject({
        id: { dataType: 'text', nullable: false },
        account_id: { dataType: 'text', nullable: false },
        provider_id: { dataType: 'text', nullable: false },
        user_id: { dataType: 'uuid', nullable: false },
        access_token_expires_at: { dataType: 'timestamp with time zone', nullable: true },
      });

      const verifications = await columnContracts(databaseUrl, 'verifications');
      expect(Object.keys(verifications)).toEqual(
        expect.arrayContaining([
          'id',
          'identifier',
          'value',
          'expires_at',
          'created_at',
          'updated_at',
        ]),
      );
      expect(verifications).toMatchObject({
        id: { dataType: 'text', nullable: false },
        identifier: { dataType: 'text', nullable: false },
        value: { dataType: 'text', nullable: false },
        expires_at: { dataType: 'timestamp with time zone', nullable: false },
      });

      const users = await columnContracts(databaseUrl, 'users');
      expect(users).toMatchObject({
        email_verified: { dataType: 'boolean', nullable: false, hasDefault: true },
        image: { dataType: 'text', nullable: true },
        updated_at: { dataType: 'timestamp with time zone', nullable: false, hasDefault: true },
        kind: { dataType: 'text', nullable: false, hasDefault: true },
      });

      const sessions = await columnContracts(databaseUrl, 'sessions');
      expect(sessions).toMatchObject({
        updated_at: { dataType: 'timestamp with time zone', nullable: false, hasDefault: true },
        ip_address: { dataType: 'text', nullable: true },
        user_agent: { dataType: 'text', nullable: true },
      });

      const households = await columnContracts(databaseUrl, 'households');
      expect(households).toMatchObject({
        pin_hash: { dataType: 'text', nullable: true },
      });
    },
    30_000,
  );

  it(
    'T-005 applies nothing on a second run',
    async () => {
      const databaseUrl = await db().createDatabase();

      const first = runMigrateCli(databaseUrl);
      expect(first.status, first.stderr).toBe(0);

      // Positive assertion: the first run must actually apply the migrations, so a
      // no-op runner cannot pass the second-run check by doing nothing twice.
      const appliedMatch = first.stdout.match(/\b(\d+) applied\b/);
      expect(appliedMatch, `first run stdout: ${first.stdout}`).not.toBeNull();
      expect(Number(appliedMatch?.[1])).toBeGreaterThan(0);

      // Ledger size tracks the .sql files on disk, keeping this robust to additive
      // migrations instead of hardcoding the current migration count.
      const files = migrationFiles();
      expect(await coreMigrationRows(databaseUrl)).toHaveLength(files.length);
      expect(await relationExists(databaseUrl, 'households')).toBe(true);

      const tablesBefore = await publicTableNames(databaseUrl);
      const ledgerBefore = await coreMigrationRows(databaseUrl);

      const second = runMigrateCli(databaseUrl);
      expect(second.status, second.stderr).toBe(0);

      expect(await publicTableNames(databaseUrl)).toEqual(tablesBefore);
      expect(await coreMigrationRows(databaseUrl)).toEqual(ledgerBefore);
      expect(second.stdout).toMatch(/\b0 applied\b/);
    },
    30_000,
  );

  it(
    'T-006 rejects a second household at the database',
    async () => {
      const databaseUrl = await db().createDatabase();

      const migrated = runMigrateCli(databaseUrl);
      expect(migrated.status, migrated.stderr).toBe(0);

      let caught: unknown;
      try {
        await withSql(databaseUrl, async (sql) => {
          await sql`insert into households (name) values ('Other')`;
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(Error);
      const error = caught as { code?: string; constraint_name?: string };
      expect(error.code).toBe('23505');
      expect(error.constraint_name).toBe('households_single');

      expect(await householdCount(databaseUrl)).toBe(1);
    },
    30_000,
  );

  it(
    'T-007 refuses to run while another process holds the migration lock',
    async () => {
      // Control run: the same CLI succeeds on a fresh database with no lock.
      // Soft so a stubbed runner cannot mask the lock-specific assertion below.
      const controlUrl = await db().createDatabase();
      const control = runMigrateCli(controlUrl);
      expect.soft(control.status, `control run stderr: ${control.stderr}`).toBe(0);

      const lockedUrl = await db().createDatabase();
      const locker = postgres(lockedUrl, { max: 1 });

      try {
        await locker`select pg_advisory_lock(${MIGRATION_LOCK_KEY}::bigint)`;

        const blocked = runMigrateCli(lockedUrl);
        expect(blocked.status).not.toBe(0);
        expect(blocked.stderr).toMatch(/another migration is running|advisory lock/i);

        expect(await relationExists(lockedUrl, 'core_migrations')).toBe(false);
        expect(await publicTableNames(lockedUrl)).toEqual([]);
      } finally {
        await locker`select pg_advisory_unlock(${MIGRATION_LOCK_KEY}::bigint)`;
        await locker.end({ timeout: 5 });
      }
    },
    30_000,
  );

  it(
    'T-008 refuses to run when an applied checksum drifted',
    async () => {
      const databaseUrl = await db().createDatabase();

      const first = runMigrateCli(databaseUrl);
      expect(first.status, first.stderr).toBe(0);
      const tablesBefore = await publicTableNames(databaseUrl);

      await withSql(databaseUrl, async (sql) => {
        await sql`
          update core_migrations
          set checksum = 'tampered'
          where name = '0001_core_schema.sql'
        `;
      });

      const second = runMigrateCli(databaseUrl);
      expect(second.status).not.toBe(0);
      expect(second.stderr).toContain('0001_core_schema.sql');

      expect(await publicTableNames(databaseUrl)).toEqual(tablesBefore);

      const ledger = await coreMigrationRows(databaseUrl);
      expect(ledger.map((row) => row.name)).toEqual(migrationFiles());
      expect(ledger.find((row) => row.name === '0001_core_schema.sql')?.checksum).toBe(
        'tampered',
      );
    },
    30_000,
  );

  it(
    'T-009 rolls back a failing migration and records only the successful one',
    async () => {
      const migrationsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beavstead-migrations-'));

      try {
        fs.writeFileSync(
          path.join(migrationsDir, '0001_ok.sql'),
          'create table probe_ok (id integer primary key);\n',
        );
        fs.writeFileSync(
          path.join(migrationsDir, '0002_bad.sql'),
          'create table probe_bad (id integer primary key);\nselect * from missing_relation;\n',
        );

        const databaseUrl = await db().createDatabase();
        const result = runMigrateCli(databaseUrl, migrationsDir);

        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain('0002_bad.sql');

        expect(await relationExists(databaseUrl, 'probe_ok')).toBe(true);
        expect(await relationExists(databaseUrl, 'probe_bad')).toBe(false);

        const ledger = await coreMigrationRows(databaseUrl);
        const names = ledger.map((row) => row.name);
        expect(names).toContain('0001_ok.sql');
        expect(names).not.toContain('0002_bad.sql');
      } finally {
        fs.rmSync(migrationsDir, { recursive: true, force: true });
      }
    },
    30_000,
  );

  it(
    'refuses a pending migration ordered before an applied migration before any transaction',
    async () => {
      const migrationsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beavstead-migrations-'));

      try {
        fs.writeFileSync(
          path.join(migrationsDir, '0002_base.sql'),
          'create table probe_base (id integer primary key);\n',
        );
        fs.writeFileSync(
          path.join(migrationsDir, '0003_higher.sql'),
          'create table probe_higher (id integer primary key);\n',
        );

        const databaseUrl = await db().createDatabase();

        const first = runMigrateCli(databaseUrl, migrationsDir);
        expect(first.status, first.stderr).toBe(0);
        expect(await relationExists(databaseUrl, 'probe_base')).toBe(true);
        expect(await relationExists(databaseUrl, 'probe_higher')).toBe(true);

        const ledger = await coreMigrationRows(databaseUrl);
        expect(ledger.map((row) => row.name)).toEqual(['0002_base.sql', '0003_higher.sql']);

        const tablesBefore = await publicTableNames(databaseUrl);
        const ledgerBefore = await coreMigrationRows(databaseUrl);

        fs.writeFileSync(
          path.join(migrationsDir, '0001_new.sql'),
          'create table probe_new (id integer primary key);\n',
        );

        const second = runMigrateCli(databaseUrl, migrationsDir);
        expect(second.status).not.toBe(0);
        expect(second.stderr).toContain('0001_new.sql');

        expect(await relationExists(databaseUrl, 'probe_new')).toBe(false);
        expect(await relationExists(databaseUrl, 'probe_higher')).toBe(true);
        expect(await publicTableNames(databaseUrl)).toEqual(tablesBefore);
        expect(await coreMigrationRows(databaseUrl)).toEqual(ledgerBefore);
      } finally {
        fs.rmSync(migrationsDir, { recursive: true, force: true });
      }
    },
    30_000,
  );
});
