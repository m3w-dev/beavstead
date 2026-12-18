import { describe, expect, it } from 'vitest';
import {
  createScopedDataAccess,
  InvalidScopeDescriptorError,
  ScopeDeniedError,
  ScopeOverrideError,
} from '../../../src/platform/db/scoped-data-access';
import type { DataScope, ScopedTable } from '../../../src/platform/db/scoped-data-access';
import {
  captureFailure,
  createNeverQueryClient,
  HOUSEHOLD_A,
  HOUSEHOLD_TABLE,
  PERSONAL_TABLE,
  ROW_A1,
  SUBJECT_1,
  SUBJECT_2,
} from './scoped-data-access-support';

function isScopeFailure(error: unknown): boolean {
  return error instanceof InvalidScopeDescriptorError || error instanceof ScopeDeniedError;
}

describe('scoped data access validation', () => {
  it('T-B4-20 rejects invalid descriptors before querying', async () => {
    const { client, calls } = createNeverQueryClient();
    const access = createScopedDataAccess(client, {
      householdId: HOUSEHOLD_A,
      subjectId: null,
    });

    const missingHousehold: ScopedTable = {
      name: 'scope_probe',
      columns: ['id', 'label'],
      scope: 'household',
    };
    const missingSubject: ScopedTable = {
      name: 'scope_probe',
      columns: ['id', 'household_id', 'label'],
      scope: 'personal',
    };
    const missingHouseholdForPersonal: ScopedTable = {
      name: 'scope_probe',
      columns: ['id', 'subject_id', 'label'],
      scope: 'personal',
    };
    const invalidKind = {
      name: 'scope_probe',
      columns: ['id', 'household_id'],
      scope: 'global',
    } as unknown as ScopedTable;

    for (const table of [
      missingHousehold,
      missingSubject,
      missingHouseholdForPersonal,
      invalidKind,
    ]) {
      const error = await captureFailure(() => access.select(table));
      expect(error).toBeInstanceOf(InvalidScopeDescriptorError);
    }

    expect(calls).toEqual([]);
  });

  it('T-B4-20 rejects empty or missing scope before querying', async () => {
    const scopes: DataScope[] = [
      { householdId: '', subjectId: null },
      { householdId: '', subjectId: SUBJECT_1 },
      { householdId: undefined as unknown as string, subjectId: null },
      {} as DataScope,
    ];

    for (const scope of scopes) {
      const { client, calls } = createNeverQueryClient();
      const error = await captureFailure(() => {
        const access = createScopedDataAccess(client, scope);
        return access.select(HOUSEHOLD_TABLE);
      });

      expect(isScopeFailure(error), `unexpected error: ${String(error)}`).toBe(true);
      expect(calls).toEqual([]);
    }
  });

  it('T-B4-20 rejects unknown and SQL-shaped identifiers before querying', async () => {
    const { client, calls } = createNeverQueryClient();
    const access = createScopedDataAccess(client, {
      householdId: HOUSEHOLD_A,
      subjectId: null,
    });

    const attempts = [
      () => access.select(HOUSEHOLD_TABLE, { where: { unknown_column: 'x' } }),
      () => access.select(HOUSEHOLD_TABLE, { columns: ['id', 'unknown_column'] }),
      () => access.select(HOUSEHOLD_TABLE, { orderBy: { column: 'unknown_column' } }),
      () => access.insert(HOUSEHOLD_TABLE, { label: 'x', unknown_column: 'y' }),
      () => access.update(HOUSEHOLD_TABLE, { unknown_column: 'x' }, { label: 'y' }),
      () => access.update(HOUSEHOLD_TABLE, { id: ROW_A1 }, { unknown_column: 'y' }),
      () => access.delete(HOUSEHOLD_TABLE, { unknown_column: 'x' }),
      () =>
        access.select({
          ...HOUSEHOLD_TABLE,
          name: 'scope_probe; drop table scope_probe',
        }),
      () =>
        access.select({
          ...HOUSEHOLD_TABLE,
          columns: ['id', 'household_id', 'label; drop table scope_probe'],
        }),
      () =>
        access.select(HOUSEHOLD_TABLE, {
          where: { 'label; drop table scope_probe': 'x' },
        }),
    ];

    for (const attempt of attempts) {
      const error = await captureFailure(attempt);
      expect(error).toBeInstanceOf(InvalidScopeDescriptorError);
    }

    expect(calls).toEqual([]);
  });

  it('T-B4-26 rejects scope overrides before querying', async () => {
    const { client, calls } = createNeverQueryClient();
    const access = createScopedDataAccess(client, {
      householdId: HOUSEHOLD_A,
      subjectId: SUBJECT_1,
    });

    const attempts = [
      () =>
        access.select(HOUSEHOLD_TABLE, {
          where: { household_id: HOUSEHOLD_A },
        }),
      () => access.select(PERSONAL_TABLE, { where: { subject_id: SUBJECT_2 } }),
      () => access.select(HOUSEHOLD_TABLE, { columns: ['id', 'household_id'] }),
      () => access.select(PERSONAL_TABLE, { columns: ['id', 'subject_id'] }),
      () =>
        access.insert(HOUSEHOLD_TABLE, {
          label: 'x',
          household_id: HOUSEHOLD_A,
        }),
      () =>
        access.insert(PERSONAL_TABLE, {
          label: 'x',
          subject_id: SUBJECT_1,
        }),
      () =>
        access.update(HOUSEHOLD_TABLE, { household_id: HOUSEHOLD_A }, { label: 'x' }),
      () =>
        access.update(HOUSEHOLD_TABLE, { id: ROW_A1 }, { household_id: HOUSEHOLD_A }),
      () =>
        access.update(PERSONAL_TABLE, { id: ROW_A1 }, { subject_id: SUBJECT_2 }),
      () => access.delete(HOUSEHOLD_TABLE, { household_id: HOUSEHOLD_A }),
      () => access.delete(PERSONAL_TABLE, { subject_id: SUBJECT_1 }),
    ];

    for (const attempt of attempts) {
      const error = await captureFailure(attempt);
      expect(error).toBeInstanceOf(ScopeOverrideError);
    }

    expect(calls).toEqual([]);
  });

  it('T-B4-18 refuses personal scope when subjectId is null before querying', async () => {
    const { client, calls } = createNeverQueryClient();
    const access = createScopedDataAccess(client, {
      householdId: HOUSEHOLD_A,
      subjectId: null,
    });

    const attempts = [
      () => access.select(PERSONAL_TABLE),
      () => access.insert(PERSONAL_TABLE, { label: 'x' }),
      () => access.update(PERSONAL_TABLE, { id: ROW_A1 }, { label: 'x' }),
      () => access.delete(PERSONAL_TABLE, { id: ROW_A1 }),
    ];

    for (const attempt of attempts) {
      const error = await captureFailure(attempt);
      expect(error).toBeInstanceOf(ScopeDeniedError);
    }

    expect(calls).toEqual([]);
  });
});
