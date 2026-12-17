/**
 * Shared support for the operator auth CLI integration tests.
 *
 * The CLI is exercised as a child process against an ephemeral, migrated
 * database, so these helpers boot a migrated database, run the CLI, and read
 * the rows it writes. Nothing here is a test: Vitest's `include` pattern only
 * picks up `*.test.ts`.
 */

import { spawnSync } from 'node:child_process';
import { expect } from 'vitest';
import { DEVICE_EMAIL } from '../../../../src/features/auth/domain/identity';
import {
  repoRoot,
  runMigrateCli,
  withSql,
} from '../../../platform/db/test-support';
import type { PostgresCluster } from '../../../platform/db/test-support';

/** Create an empty database and apply the real migrations to it. */
export async function migratedDatabase(cluster: PostgresCluster): Promise<string> {
  const databaseUrl = await cluster.createDatabase();
  const migrated = runMigrateCli(databaseUrl);
  expect(migrated.status, migrated.stderr).toBe(0);
  return databaseUrl;
}

export interface CliResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Run the auth CLI in this checkout against `databaseUrl`. */
export function runAuthCli(databaseUrl: string, args: readonly string[]): CliResult {
  const result = spawnSync(
    process.execPath,
    ['--conditions=react-server', 'src/features/auth/cli/main.ts', ...args],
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
export function expectSuccess(label: string, result: CliResult): void {
  expect(
    result.status,
    `${label} failed\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
  ).toBe(0);
}

/** Assert a CLI invocation failed, echoing its output when it did not. */
export function expectFailure(label: string, result: CliResult): void {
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
export function inviteToken(result: CliResult): string {
  const match = /invite\?token=([A-Za-z0-9_-]+)/.exec(result.stdout);
  if (match === null || match[1] === undefined) {
    throw new Error(
      `invite link with a token was not printed\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
    );
  }
  return match[1];
}

export interface InviteRow {
  email: string;
  role: string;
  token_hash: string;
  accepted_at: Date | null;
}

/** Pending invites for `email`, newest first. */
export async function pendingInvites(
  databaseUrl: string,
  email: string,
): Promise<InviteRow[]> {
  return withSql(databaseUrl, async (sql) => {
    return sql<InviteRow[]>`
      select email, role, token_hash, accepted_at
      from invites
      where lower(email) = lower(${email}) and accepted_at is null
      order by created_at desc, id desc
    `;
  });
}

export async function userCount(databaseUrl: string): Promise<number> {
  return withSql(databaseUrl, async (sql) => {
    const rows = await sql<{ count: number }[]>`select count(*)::int as count from users`;
    return rows[0]?.count ?? -1;
  });
}

export async function householdPinHash(databaseUrl: string): Promise<string | null> {
  return withSql(databaseUrl, async (sql) => {
    const rows = await sql<{ pin_hash: string | null }[]>`
      select pin_hash from households limit 1
    `;
    return rows[0]?.pin_hash ?? null;
  });
}

export interface DeviceUserRow {
  id: string;
  email: string;
  role: string;
  kind: string;
  email_verified: boolean;
}

export async function deviceUsers(databaseUrl: string): Promise<DeviceUserRow[]> {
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
export async function textColumnsEqualTo(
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
