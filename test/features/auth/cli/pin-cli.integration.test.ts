/**
 * Integration tests for the operator auth CLI set-pin commands
 * (`src/features/auth/cli/main.ts`).
 *
 * Each test owns a fresh database because the CLI mutates the single household
 * and its reserved device user.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashToken } from '../../../../src/features/auth/data/crypto/token-service';
import { DEVICE_EMAIL } from '../../../../src/features/auth/domain/identity';
import { startPostgresCluster, withSql } from '../../../platform/db/test-support';
import type { PostgresCluster } from '../../../platform/db/test-support';
import {
  deviceUsers,
  expectFailure,
  expectSuccess,
  householdPinHash,
  migratedDatabase,
  runAuthCli,
  textColumnsEqualTo,
} from '../support';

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

describe.skipIf(!enabled)('auth CLI (integration)', () => {
  beforeAll(async () => {
    cluster = await startPostgresCluster();
  }, 60_000);

  afterAll(async () => {
    await cluster?.stop();
  }, 30_000);

  it(
    'set-pin hashes the PIN, ensures the device user, and is idempotent',
    async () => {
      const databaseUrl = await migratedDatabase(db());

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
    'rejects a malformed PIN without changing the stored PIN',
    async () => {
      const databaseUrl = await migratedDatabase(db());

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
});
