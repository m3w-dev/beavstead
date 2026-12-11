/**
 * Integration tests for the operator auth CLI (`src/features/auth/cli/main.ts`).
 *
 * The CLI is exercised as a child process against an ephemeral, migrated
 * database so the test covers argument handling, exit codes, stdout, and the
 * rows the commands actually write. Each test owns a fresh database because
 * the CLI mutates the single household and its reserved device user.
 */

import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashToken } from '../../../../src/features/auth/data/crypto/token-service';
import { DEVICE_EMAIL } from '../../../../src/features/auth/domain/identity';
import {
  repoRoot,
  runMigrateCli,
  startPostgresCluster,
  withSql,
} from '../../../platform/db/test-support';
import type { PostgresCluster } from '../../../platform/db/test-support';

const enabled = process.env.BEAVSTEAD_TEST_PG === '1';

/** A PIN accepted by `hashPin` and the CLI. */
const VALID_PIN = '123456';

let cluster: PostgresCluster | undefined;

function db(): PostgresCluster {
  if (cluster === undefined) {
    throw new Error('Postgres test cluster was not started');
  }
  return cluster;
}

/** Create an empty database and apply the real migrations to it. */
async function migratedDatabase(): Promise<string> {
  const databaseUrl = await db().createDatabase();
  const migrated = runMigrateCli(databaseUrl);
  expect(migrated.status, migrated.stderr).toBe(0);
  return databaseUrl;
}

interface CliResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Run the auth CLI in this checkout against `databaseUrl`. */
function runAuthCli(databaseUrl: string, args: readonly string[]): CliResult {
  const result = spawnSync(
    process.execPath,
    ['src/features/auth/cli/main.ts', ...args],
    {
      cwd: repoRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      encoding: 'utf8',
      timeout: 30_000,
    },
  );

  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

/** Assert a CLI invocation succeeded, echoing its output when it did not. */
function expectSuccess(label: string, result: CliResult): void {
  expect(
    result.status,
    `${label} failed\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
  ).toBe(0);
}

/** Assert a CLI invocation failed, echoing its output when it did not. */
function expectFailure(label: string, result: CliResult): void {
  // A missing or unparseable entrypoint also exits non-zero, so a failure-path
  // test would pass vacuously without proving the CLI ran and rejected input.
  expect(
    /Cannot find module|ERR_MODULE_NOT_FOUND|SyntaxError/.test(result.stderr),
    `${label} did not start the CLI\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
  ).toBe(false);

  expect(
    result.status,
    `${label} unexpectedly succeeded\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
  ).not.toBe(0);
}

/** Pull the raw invite token out of the link the CLI prints once. */
function inviteToken(result: CliResult): string {
  const match = /invite\?token=([A-Za-z0-9_-]+)/.exec(result.stdout);
  if (match === null || match[1] === undefined) {
    throw new Error(
      `invite link with a token was not printed\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
    );
  }
  return match[1];
}

interface InviteRow {
  email: string;
  role: string;
  token_hash: string;
  accepted_at: Date | null;
}

/** Pending invites for `email`, newest first. */
async function pendingInvites(databaseUrl: string, email: string): Promise<InviteRow[]> {
  return withSql(databaseUrl, async (sql) => {
    return sql<InviteRow[]>`
      select email, role, token_hash, accepted_at
      from invites
      where lower(email) = lower(${email}) and accepted_at is null
      order by created_at desc, id desc
    `;
  });
}

async function userCount(databaseUrl: string): Promise<number> {
  return withSql(databaseUrl, async (sql) => {
    const rows = await sql<{ count: number }[]>`select count(*)::int as count from users`;
    return rows[0]?.count ?? -1;
  });
}

async function householdPinHash(databaseUrl: string): Promise<string | null> {
  return withSql(databaseUrl, async (sql) => {
    const rows = await sql<{ pin_hash: string | null }[]>`
      select pin_hash from households limit 1
    `;
    return rows[0]?.pin_hash ?? null;
  });
}

interface DeviceUserRow {
  id: string;
  email: string;
  role: string;
  kind: string;
  email_verified: boolean;
}

async function deviceUsers(databaseUrl: string): Promise<DeviceUserRow[]> {
  return withSql(databaseUrl, async (sql) => {
    return sql<DeviceUserRow[]>`
      select id, email, role, kind, email_verified
      from users
      where lower(email) = lower(${DEVICE_EMAIL})
    `;
  });
}

/**
 * Names of public text columns whose value is exactly `value`.
 *
 * The CLI only writes text columns (invite rows, the household PIN hash, and
 * the device user), so an exact-match scan is enough to prove the raw PIN was
 * not persisted verbatim anywhere.
 */
async function textColumnsEqualTo(
  databaseUrl: string,
  value: string,
): Promise<string[]> {
  return withSql(databaseUrl, async (sql) => {
    const columns = await sql<{ table_name: string; column_name: string }[]>`
      select table_name, column_name
      from information_schema.columns
      where table_schema = 'public'
        and data_type in ('text', 'character varying', 'character')
      order by table_name, column_name
    `;

    const matches: string[] = [];
    for (const column of columns) {
      const rows = await sql.unsafe<{ count: number }[]>(
        `select count(*)::int as count
         from public."${column.table_name}"
         where "${column.column_name}"::text = $1`,
        [value],
      );
      if ((rows[0]?.count ?? 0) > 0) {
        matches.push(`${column.table_name}.${column.column_name}`);
      }
    }
    return matches;
  });
}

describe.skipIf(!enabled)('auth CLI (integration)', () => {
  beforeAll(async () => {
    cluster = await startPostgresCluster();
  }, 60_000);

  afterAll(async () => {
    await cluster?.stop();
  }, 30_000);

  it(
    'invite prints the raw token once and stores only its hash',
    async () => {
      const databaseUrl = await migratedDatabase();

      const result = runAuthCli(databaseUrl, ['invite', 'Admin@Example.com', 'admin']);
      expectSuccess('invite Admin@Example.com admin', result);

      const token = inviteToken(result);
      const invites = await pendingInvites(databaseUrl, 'admin@example.com');

      expect(invites).toHaveLength(1);
      expect(invites[0]).toMatchObject({
        email: 'admin@example.com',
        role: 'admin',
        token_hash: hashToken(token),
        accepted_at: null,
      });
      expect(invites[0]?.token_hash).not.toBe(token);
      expect(await userCount(databaseUrl)).toBe(0);
    },
    30_000,
  );

  it(
    're-inviting rotates the token and leaves one pending invite',
    async () => {
      const databaseUrl = await migratedDatabase();

      const first = runAuthCli(databaseUrl, ['invite', 'Admin@Example.com', 'admin']);
      expectSuccess('first invite Admin@Example.com admin', first);
      const firstToken = inviteToken(first);

      const second = runAuthCli(databaseUrl, ['invite', 'Admin@Example.com', 'admin']);
      expectSuccess('second invite Admin@Example.com admin', second);
      const secondToken = inviteToken(second);

      expect(secondToken).not.toBe(firstToken);

      const invites = await pendingInvites(databaseUrl, 'admin@example.com');
      expect(invites).toHaveLength(1);
      expect(invites[0]?.token_hash).toBe(hashToken(secondToken));

      const oldToken = await withSql(databaseUrl, async (sql) => {
        return sql`
          select 1 from invites where token_hash = ${hashToken(firstToken)}
        `;
      });
      expect(oldToken).toHaveLength(0);
    },
    30_000,
  );

  it(
    'set-pin hashes the PIN, ensures the device user, and is idempotent',
    async () => {
      const databaseUrl = await migratedDatabase();

      const first = runAuthCli(databaseUrl, ['set-pin', VALID_PIN]);
      expectSuccess(`set-pin ${VALID_PIN}`, first);

      const pinHash = await householdPinHash(databaseUrl);
      expect(pinHash).toMatch(/^scrypt\$/);

      const users = await deviceUsers(databaseUrl);
      expect(users).toHaveLength(1);
      expect(users[0]).toMatchObject({
        email: DEVICE_EMAIL,
        role: 'limited',
        kind: 'device',
        email_verified: true,
      });
      const firstUserId = users[0]?.id;
      if (firstUserId === undefined) {
        throw new Error('the device user id was not created');
      }

      const syntheticToken = 'synthetic-device-session';
      await withSql(databaseUrl, async (sql) => {
        await sql`
          insert into sessions (household_id, user_id, token_hash, kind, expires_at)
          select
            household_id,
            id,
            ${hashToken(syntheticToken)},
            'device',
            now() + interval '15 minutes'
          from users
          where id = ${firstUserId}
        `;
      });

      expect(await textColumnsEqualTo(databaseUrl, VALID_PIN)).toEqual([]);

      const second = runAuthCli(databaseUrl, ['set-pin', VALID_PIN]);
      expectSuccess(`second set-pin ${VALID_PIN}`, second);

      const usersAfter = await deviceUsers(databaseUrl);
      expect(usersAfter).toHaveLength(1);
      expect(usersAfter[0]?.id).toBe(firstUserId);

      const syntheticSessions = await withSql(databaseUrl, async (sql) => {
        return sql<{ id: string }[]>`
          select id from sessions where token_hash = ${hashToken(syntheticToken)}
        `;
      });
      expect(syntheticSessions).toHaveLength(0);
    },
    30_000,
  );

  it(
    'rejects an invalid invite role',
    async () => {
      const databaseUrl = await migratedDatabase();

      const result = runAuthCli(databaseUrl, ['invite', 'owner@example.com', 'owner']);
      expectFailure('invite with role owner', result);
    },
    30_000,
  );

  it(
    'rejects a malformed PIN without changing the stored PIN',
    async () => {
      const databaseUrl = await migratedDatabase();

      const valid = runAuthCli(databaseUrl, ['set-pin', VALID_PIN]);
      expectSuccess(`set-pin ${VALID_PIN}`, valid);
      const pinHashBefore = await householdPinHash(databaseUrl);
      expect(pinHashBefore).toMatch(/^scrypt\$/);

      const malformed = runAuthCli(databaseUrl, ['set-pin', '12345']);
      expectFailure('set-pin 12345', malformed);

      expect(await householdPinHash(databaseUrl)).toBe(pinHashBefore);
    },
    30_000,
  );

  it(
    'rejects missing arguments',
    async () => {
      const databaseUrl = await migratedDatabase();

      expectFailure('invite without arguments', runAuthCli(databaseUrl, ['invite']));
      expectFailure('set-pin without a PIN', runAuthCli(databaseUrl, ['set-pin']));
    },
    30_000,
  );
});
