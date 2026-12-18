import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createScopedDataAccess,
  InvalidScopeDescriptorError,
  ScopeDeniedError,
} from '../../../src/platform/db/scoped-data-access';
import type { DataScope, ScopedTable } from '../../../src/platform/db/scoped-data-access';
import {
  captureFailure,
  HOUSEHOLD_A,
  HOUSEHOLD_TABLE,
} from './scoped-data-access-support';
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

function isScopeFailure(error: unknown): boolean {
  return error instanceof InvalidScopeDescriptorError || error instanceof ScopeDeniedError;
}

describe.skipIf(!enabled)('scoped data access validation (integration)', () => {
  beforeAll(async () => {
    database = await startScopedTestDatabase();
  }, 60_000);

  afterAll(async () => {
    await database?.stop();
  }, 30_000);

  it(
    'T-B4-20 rejects empty scope and invalid descriptors without touching the database',
    async () => {
      await db().runScenario(async (sql) => {
        const before = await db().rawRows(sql);
        const access = createScopedDataAccess(sql, {
          householdId: HOUSEHOLD_A,
          subjectId: null,
        });

        const emptyScope = await captureFailure(() => {
          const invalid = createScopedDataAccess(sql, {
            householdId: '',
            subjectId: null,
          });
          return invalid.select(HOUSEHOLD_TABLE);
        });
        expect(isScopeFailure(emptyScope)).toBe(true);

        const missingScope = await captureFailure(() => {
          const invalid = createScopedDataAccess(sql, {} as DataScope);
          return invalid.select(HOUSEHOLD_TABLE);
        });
        expect(isScopeFailure(missingScope)).toBe(true);

        const invalidDescriptor: ScopedTable = {
          name: 'scope_probe',
          columns: ['id', 'label'],
          scope: 'household',
        };
        expect(await captureFailure(() => access.select(invalidDescriptor))).toBeInstanceOf(
          InvalidScopeDescriptorError,
        );

        const invalidPersonal: ScopedTable = {
          name: 'scope_probe',
          columns: ['id', 'household_id', 'label'],
          scope: 'personal',
        };
        expect(await captureFailure(() => access.select(invalidPersonal))).toBeInstanceOf(
          InvalidScopeDescriptorError,
        );

        expect(await db().rawRows(sql)).toEqual(before);
      });
    },
    30_000,
  );

  it(
    'T-B4-26 rejects SQL-shaped identifiers and leaves SQL-shaped values inert',
    async () => {
      await db().runScenario(async (sql) => {
        const before = await db().rawRows(sql);
        const access = createScopedDataAccess(sql, {
          householdId: HOUSEHOLD_A,
          subjectId: null,
        });

        const columnFailure = await captureFailure(() =>
          access.select(HOUSEHOLD_TABLE, {
            where: { 'label; drop table scope_probe': 'x' },
          }),
        );
        expect(columnFailure).toBeInstanceOf(InvalidScopeDescriptorError);

        const tableFailure = await captureFailure(() =>
          access.select({
            name: 'scope_probe; drop table scope_probe',
            columns: ['id', 'household_id'],
            scope: 'household',
          }),
        );
        expect(tableFailure).toBeInstanceOf(InvalidScopeDescriptorError);

        expect(
          await access.select(HOUSEHOLD_TABLE, {
            where: { label: "x' or '1'='1" },
          }),
        ).toEqual([]);

        const payload = "x'); drop table scope_probe; --";
        await access.insert(HOUSEHOLD_TABLE, { label: payload, amount: 7 });
        expect(await db().rawRowByLabel(sql, payload)).toMatchObject({
          label: payload,
          household_id: HOUSEHOLD_A,
          amount: 7,
        });

        const after = await db().rawRows(sql);
        expect(after).toHaveLength(before.length + 1);
        expect(after.filter((row) => row.label !== payload)).toEqual(before);

        const relation = await sql<{ present: boolean }[]>`
          select to_regclass('scope_probe') is not null as present
        `;
        expect(relation[0]?.present).toBe(true);
      });
    },
    30_000,
  );
});
