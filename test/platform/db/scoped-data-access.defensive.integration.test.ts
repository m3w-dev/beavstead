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
  HOUSEHOLD_B,
  HOUSEHOLD_TABLE,
  PERSONAL_TABLE,
  ROW_A2,
  ROW_A3,
  ROW_B1,
  SUBJECT_1,
  SUBJECT_2,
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

  it(
    'retains the validated scope snapshot after caller mutation',
    async () => {
      await db().runScenario(async (sql) => {
        const scope = {
          householdId: HOUSEHOLD_A,
          subjectId: SUBJECT_1 as string | null,
        };
        const access = createScopedDataAccess(sql, scope);

        scope.householdId = HOUSEHOLD_B;
        scope.subjectId = SUBJECT_2;

        const householdRows = await access.select<ProbeRow>(HOUSEHOLD_TABLE);
        expect(householdRows.map((row) => row.label).sort()).toEqual([
          'a-household-only',
          'a-subject-1',
          'a-subject-2',
        ]);

        const personalRows = await access.select<ProbeRow>(PERSONAL_TABLE);
        expect(personalRows.map((row) => row.label)).toEqual(['a-subject-1']);

        await access.insert(HOUSEHOLD_TABLE, {
          label: 'snapshot-household',
          amount: 7,
        });
        expect(await db().rawRowByLabel(sql, 'snapshot-household')).toMatchObject({
          household_id: HOUSEHOLD_A,
          subject_id: null,
        });

        await access.insert(PERSONAL_TABLE, {
          label: 'snapshot-personal',
          amount: 8,
        });
        expect(await db().rawRowByLabel(sql, 'snapshot-personal')).toMatchObject({
          household_id: HOUSEHOLD_A,
          subject_id: SUBJECT_1,
        });

        expect(
          await access.update<ProbeRow>(
            HOUSEHOLD_TABLE,
            { id: ROW_A2 },
            { label: 'snapshot-updated' },
          ),
        ).toHaveLength(1);
        expect((await db().rawRowById(sql, ROW_A2))?.label).toBe('snapshot-updated');

        expect(await access.delete(HOUSEHOLD_TABLE, { id: ROW_B1 })).toBe(0);
        expect(await db().rawRowById(sql, ROW_B1)).toBeDefined();

        expect(await access.delete(HOUSEHOLD_TABLE, { id: ROW_A3 })).toBe(1);
        expect(await db().rawRowById(sql, ROW_A3)).toBeUndefined();
      });
    },
    30_000,
  );
});
