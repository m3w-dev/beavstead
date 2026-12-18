import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScopedDataAccess } from '../../../src/platform/db/scoped-data-access';
import {
  HOUSEHOLD_A,
  HOUSEHOLD_TABLE,
  PERSONAL_TABLE,
  SUBJECT_1,
} from './scoped-data-access-support';
import type { ProbeRow } from './scoped-data-access-support';
import { startScopedTestDatabase } from './scoped-data-access-db-support';
import type { ScopedTestDatabase } from './scoped-data-access-db-support';

const enabled = process.env.BEAVSTEAD_TEST_PG === '1';

let database: ScopedTestDatabase | undefined;

function db(): ScopedTestDatabase {
  if (database === undefined) {
    throw new Error('Postgres test database was not prepared');
  }
  return database;
}

type ProjectedRow = Pick<ProbeRow, 'label' | 'amount'>;

describe.skipIf(!enabled)('scoped data access select options (integration)', () => {
  beforeAll(async () => {
    database = await startScopedTestDatabase();
  }, 60_000);

  afterAll(async () => {
    await database?.stop();
  }, 30_000);

  it(
    'selects projected rows with ascending, descending, and limited ordering',
    async () => {
      await db().runScenario(async (sql) => {
        const access = createScopedDataAccess(sql, {
          householdId: HOUSEHOLD_A,
          subjectId: null,
        });

        const ascending = await access.select<ProjectedRow>(HOUSEHOLD_TABLE, {
          columns: ['label', 'amount'],
          orderBy: { column: 'label', direction: 'asc' },
        });
        expect(ascending).toEqual([
          { label: 'a-household-only', amount: 30 },
          { label: 'a-subject-1', amount: 10 },
          { label: 'a-subject-2', amount: 20 },
        ]);

        const descending = await access.select<ProjectedRow>(HOUSEHOLD_TABLE, {
          columns: ['label', 'amount'],
          orderBy: { column: 'amount', direction: 'desc' },
          limit: 2,
        });
        expect(descending).toEqual([
          { label: 'a-household-only', amount: 30 },
          { label: 'a-subject-2', amount: 20 },
        ]);

        const defaultDirection = await access.select<Pick<ProbeRow, 'label'>>(
          HOUSEHOLD_TABLE,
          {
            columns: ['label'],
            orderBy: { column: 'amount' },
            limit: 2,
          },
        );
        expect(defaultDirection).toEqual([
          { label: 'a-subject-1' },
          { label: 'a-subject-2' },
        ]);
      });
    },
    30_000,
  );

  it(
    'keeps personal subject scoping while applying projection, order, and limit',
    async () => {
      await db().runScenario(async (sql) => {
        const access = createScopedDataAccess(sql, {
          householdId: HOUSEHOLD_A,
          subjectId: SUBJECT_1,
        });

        await access.insert(PERSONAL_TABLE, {
          label: 'a-subject-1-early',
          amount: 5,
        });
        await access.insert(PERSONAL_TABLE, {
          label: 'a-subject-1-late',
          amount: 25,
        });

        const rows = await access.select<ProjectedRow>(PERSONAL_TABLE, {
          columns: ['label', 'amount'],
          orderBy: { column: 'amount', direction: 'desc' },
          limit: 2,
        });
        expect(rows).toEqual([
          { label: 'a-subject-1-late', amount: 25 },
          { label: 'a-subject-1', amount: 10 },
        ]);
      });
    },
    30_000,
  );
});
