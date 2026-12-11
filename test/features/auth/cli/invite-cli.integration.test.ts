/**
 * Integration tests for the operator auth CLI invite commands
 * (`src/features/auth/cli/main.ts`).
 *
 * Each test owns a fresh database because the CLI mutates the single household
 * and its reserved device user.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashToken } from '../../../../src/features/auth/data/crypto/token-service';
import { startPostgresCluster, withSql } from '../../../platform/db/test-support';
import type { PostgresCluster } from '../../../platform/db/test-support';
import {
  expectFailure,
  expectSuccess,
  inviteToken,
  migratedDatabase,
  pendingInvites,
  runAuthCli,
  userCount,
} from '../support';

const enabled = process.env.BEAVSTEAD_TEST_PG === '1';

let cluster: PostgresCluster | undefined;

function db(): PostgresCluster {
  if (cluster === undefined) {
    throw new Error('Postgres test cluster was not started');
  }
  return cluster;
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
      const databaseUrl = await migratedDatabase(db());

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
      const databaseUrl = await migratedDatabase(db());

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
    'rejects an invalid invite role',
    async () => {
      const databaseUrl = await migratedDatabase(db());

      const result = runAuthCli(databaseUrl, ['invite', 'owner@example.com', 'owner']);
      expectFailure('invite with role owner', result);
    },
    30_000,
  );
});
