/**
 * Integration tests for the operator auth CLI argument handling
 * (`src/features/auth/cli/main.ts`).
 *
 * Each test owns a fresh database because the CLI mutates the single household
 * and its reserved device user.
 */

import { afterAll, beforeAll, describe, it } from 'vitest';
import { startPostgresCluster } from '../../../platform/db/test-support';
import type { PostgresCluster } from '../../../platform/db/test-support';
import {
  expectFailure,
  migratedDatabase,
  runAuthCli,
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
    'rejects missing arguments',
    async () => {
      const databaseUrl = await migratedDatabase(db());

      expectFailure('invite without arguments', runAuthCli(databaseUrl, ['invite']));
      expectFailure('set-pin without a PIN', runAuthCli(databaseUrl, ['set-pin']));
    },
    30_000,
  );
});
