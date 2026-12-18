import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createScopedDataAccess,
  ScopeDeniedError,
  ScopeOverrideError,
} from '../../../src/platform/db/scoped-data-access';
import {
  captureFailure,
  HOUSEHOLD_A,
  HOUSEHOLD_B,
  HOUSEHOLD_TABLE,
  JOBS_TABLE,
  MISSING_HOUSEHOLD,
  PERSONAL_TABLE,
  ROW_A1,
  ROW_A2,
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

describe.skipIf(!enabled)('scoped data access (integration)', () => {
  beforeAll(async () => {
    database = await startScopedTestDatabase();
  }, 60_000);

  afterAll(async () => {
    await database?.stop();
  }, 30_000);

  it(
    'T-B4-15 selects only in-scope rows and returns zero for a foreign household',
    async () => {
      await db().runScenario(async (sql) => {
        const householdA = createScopedDataAccess(sql, {
          householdId: HOUSEHOLD_A,
          subjectId: null,
        });

        const rows = await householdA.select<ProbeRow>(HOUSEHOLD_TABLE);
        expect(rows.map((row) => row.label).sort()).toEqual([
          'a-household-only',
          'a-subject-1',
          'a-subject-2',
        ]);

        const member = createScopedDataAccess(sql, {
          householdId: HOUSEHOLD_A,
          subjectId: SUBJECT_1,
        });
        const householdRows = await member.select<ProbeRow>(HOUSEHOLD_TABLE);
        expect(householdRows.map((row) => row.label).sort()).toEqual([
          'a-household-only',
          'a-subject-1',
          'a-subject-2',
        ]);

        expect(
          await householdA.select<ProbeRow>(HOUSEHOLD_TABLE, {
            where: { id: ROW_B1 },
          }),
        ).toEqual([]);

        const missing = createScopedDataAccess(sql, {
          householdId: MISSING_HOUSEHOLD,
          subjectId: null,
        });
        expect(await missing.select<ProbeRow>(HOUSEHOLD_TABLE)).toEqual([]);
        expect(await missing.select(JOBS_TABLE)).toEqual([]);
      });
    },
    30_000,
  );

  it(
    'T-B4-16 injects the household on insert and rejects a supplied household id',
    async () => {
      await db().runScenario(async (sql) => {
        const access = createScopedDataAccess(sql, {
          householdId: HOUSEHOLD_A,
          subjectId: null,
        });

        await access.insert(HOUSEHOLD_TABLE, { label: 'inserted', amount: 99 });
        expect(await db().rawRowByLabel(sql, 'inserted')).toMatchObject({
          household_id: HOUSEHOLD_A,
          subject_id: null,
          label: 'inserted',
          amount: 99,
        });

        const before = await db().rawRows(sql);
        const foreign = await captureFailure(() =>
          access.insert(HOUSEHOLD_TABLE, {
            label: 'bad-foreign',
            household_id: HOUSEHOLD_B,
          }),
        );
        expect(foreign).toBeInstanceOf(ScopeOverrideError);

        const own = await captureFailure(() =>
          access.insert(HOUSEHOLD_TABLE, {
            label: 'bad-own',
            household_id: HOUSEHOLD_A,
          }),
        );
        expect(own).toBeInstanceOf(ScopeOverrideError);
        expect(await db().rawRows(sql)).toEqual(before);
      });
    },
    30_000,
  );

  it(
    'T-B4-17 scopes update and delete to the household and rejects moving rows',
    async () => {
      await db().runScenario(async (sql) => {
        const access = createScopedDataAccess(sql, {
          householdId: HOUSEHOLD_A,
          subjectId: null,
        });

        const updated = await access.update<ProbeRow>(
          HOUSEHOLD_TABLE,
          { id: ROW_A1 },
          { label: 'a1-updated' },
        );
        expect(updated).toHaveLength(1);
        expect(updated[0]?.label).toBe('a1-updated');
        expect((await db().rawRowById(sql, ROW_A1))?.label).toBe('a1-updated');

        expect(
          await access.update(HOUSEHOLD_TABLE, { id: ROW_B1 }, { label: 'hacked' }),
        ).toEqual([]);
        expect((await db().rawRowById(sql, ROW_B1))?.label).toBe('b-subject-1');

        const movePatch = await captureFailure(() =>
          access.update(HOUSEHOLD_TABLE, { id: ROW_A1 }, { household_id: HOUSEHOLD_B }),
        );
        expect(movePatch).toBeInstanceOf(ScopeOverrideError);

        const moveWhere = await captureFailure(() =>
          access.update(
            HOUSEHOLD_TABLE,
            { household_id: HOUSEHOLD_B },
            { label: 'hacked' },
          ),
        );
        expect(moveWhere).toBeInstanceOf(ScopeOverrideError);
        expect((await db().rawRowById(sql, ROW_A1))?.household_id).toBe(HOUSEHOLD_A);

        expect(await access.delete(HOUSEHOLD_TABLE, { id: ROW_A2 })).toBe(1);
        expect(await access.delete(HOUSEHOLD_TABLE, { id: ROW_B1 })).toBe(0);
        expect(await db().rawRowById(sql, ROW_B1)).toBeDefined();

        expect(await access.delete(HOUSEHOLD_TABLE)).toBe(2);
        expect((await db().rawRows(sql)).map((row) => row.id)).toEqual([ROW_B1]);
      });
    },
    30_000,
  );

  it(
    'T-B4-18 refuses personal scope for a null subject while household scope works',
    async () => {
      await db().runScenario(async (sql) => {
        const device = createScopedDataAccess(sql, {
          householdId: HOUSEHOLD_A,
          subjectId: null,
        });

        expect(await device.select<ProbeRow>(HOUSEHOLD_TABLE)).toHaveLength(3);

        const before = await db().rawRows(sql);
        const failures = await Promise.all([
          captureFailure(() => device.select(PERSONAL_TABLE)),
          captureFailure(() => device.insert(PERSONAL_TABLE, { label: 'x' })),
          captureFailure(() =>
            device.update(PERSONAL_TABLE, { id: ROW_A1 }, { label: 'x' }),
          ),
          captureFailure(() => device.delete(PERSONAL_TABLE, { id: ROW_A1 })),
        ]);
        for (const failure of failures) {
          expect(failure).toBeInstanceOf(ScopeDeniedError);
        }
        expect(await db().rawRows(sql)).toEqual(before);
      });
    },
    30_000,
  );

  it(
    'T-B4-19 injects subject_id for personal scope and isolates other subjects',
    async () => {
      await db().runScenario(async (sql) => {
        const subjectOne = createScopedDataAccess(sql, {
          householdId: HOUSEHOLD_A,
          subjectId: SUBJECT_1,
        });

        const visible = await subjectOne.select<ProbeRow>(PERSONAL_TABLE);
        expect(visible.map((row) => row.label)).toEqual(['a-subject-1']);
        expect(
          await subjectOne.select(PERSONAL_TABLE, { where: { id: ROW_A2 } }),
        ).toEqual([]);

        await subjectOne.insert(PERSONAL_TABLE, { label: 'personal-new', amount: 5 });
        expect(await db().rawRowByLabel(sql, 'personal-new')).toMatchObject({
          household_id: HOUSEHOLD_A,
          subject_id: SUBJECT_1,
          label: 'personal-new',
          amount: 5,
        });

        const overrideSubject = await captureFailure(() =>
          subjectOne.insert(PERSONAL_TABLE, { label: 'bad', subject_id: SUBJECT_2 }),
        );
        expect(overrideSubject).toBeInstanceOf(ScopeOverrideError);

        const overrideHousehold = await captureFailure(() =>
          subjectOne.insert(PERSONAL_TABLE, { label: 'bad', household_id: HOUSEHOLD_B }),
        );
        expect(overrideHousehold).toBeInstanceOf(ScopeOverrideError);

        expect(
          await subjectOne.update(PERSONAL_TABLE, { id: ROW_A2 }, { label: 'hacked' }),
        ).toEqual([]);
        expect((await db().rawRowById(sql, ROW_A2))?.label).toBe('a-subject-2');

        const moveSubject = await captureFailure(() =>
          subjectOne.update(PERSONAL_TABLE, { id: ROW_A1 }, { subject_id: SUBJECT_2 }),
        );
        expect(moveSubject).toBeInstanceOf(ScopeOverrideError);
        expect((await db().rawRowById(sql, ROW_A1))?.subject_id).toBe(SUBJECT_1);

        expect(await subjectOne.delete(PERSONAL_TABLE, { id: ROW_A2 })).toBe(0);
        expect(await db().rawRowById(sql, ROW_A2)).toBeDefined();

        const ownUpdate = await subjectOne.update<ProbeRow>(
          PERSONAL_TABLE,
          { id: ROW_A1 },
          { label: 'a1-personal-updated' },
        );
        expect(ownUpdate).toHaveLength(1);
        expect((await db().rawRowById(sql, ROW_A1))?.label).toBe('a1-personal-updated');
      });
    },
    30_000,
  );
});
