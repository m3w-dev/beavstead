/**
 * Shared fixtures for scoped data-access tests.
 *
 * This file is not a test; Vitest only collects `*.test.ts`. It holds synthetic
 * identifiers and table descriptors so unit and integration suites exercise the
 * same contract without duplicating literals.
 */

import type { ScopedTable } from '../../../src/platform/db/scoped-data-access';

type DatabaseClient = Parameters<
  typeof import('../../../src/platform/db/scoped-data-access').createScopedDataAccess
>[0];

export const HOUSEHOLD_A = '11111111-1111-4111-8111-111111111111';
export const HOUSEHOLD_B = '22222222-2222-4222-8222-222222222222';
export const MISSING_HOUSEHOLD = '99999999-9999-4999-8999-999999999999';
export const SUBJECT_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const SUBJECT_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

export const ROW_A1 = '10000000-0000-4000-8000-000000000001';
export const ROW_A2 = '10000000-0000-4000-8000-000000000002';
export const ROW_A3 = '10000000-0000-4000-8000-000000000003';
export const ROW_B1 = '20000000-0000-4000-8000-000000000001';

export type ProbeRow = {
  id: string;
  household_id: string;
  subject_id: string | null;
  label: string;
  amount: number;
};

/** Test-owned table created only inside a throwaway integration database. */
export const HOUSEHOLD_TABLE: ScopedTable = {
  name: 'scope_probe',
  columns: ['id', 'household_id', 'subject_id', 'label', 'amount'],
  scope: 'household',
};

export const PERSONAL_TABLE: ScopedTable = {
  name: 'scope_probe',
  columns: ['id', 'household_id', 'subject_id', 'label', 'amount'],
  scope: 'personal',
};

/** Real household-scoped table from the core schema. */
export const JOBS_TABLE: ScopedTable = {
  name: 'jobs',
  columns: [
    'id',
    'household_id',
    'mod_id',
    'kind',
    'payload',
    'run_at',
    'status',
    'attempts',
    'max_attempts',
    'idempotency_key',
    'locked_at',
    'locked_by',
    'last_error',
    'created_at',
    'updated_at',
  ],
  scope: 'household',
};

export async function captureFailure(action: () => unknown): Promise<unknown> {
  try {
    await action();
  } catch (error) {
    return error;
  }
  throw new Error('expected the operation to fail');
}

export interface NeverQueryClient {
  readonly client: DatabaseClient;
  readonly calls: string[];
}

/**
 * Build a callable database-client stand-in that records any attempted query
 * and throws. Validation tests assert `calls` stays empty, proving refusals
 * happen before the database is touched.
 */
export function createNeverQueryClient(): NeverQueryClient {
  const calls: string[] = [];
  const fail = (label: string): never => {
    calls.push(label);
    throw new Error(`unexpected database call: ${label}`);
  };

  const target = ((..._args: unknown[]) => fail('sql')) as unknown as Record<
    PropertyKey,
    unknown
  >;

  const proxy = new Proxy(target, {
    apply() {
      return fail('sql');
    },
    get(inner, property) {
      if (property === 'then') {
        return undefined;
      }
      if (typeof property === 'symbol') {
        return Reflect.get(inner, property);
      }
      return (..._args: unknown[]) => fail(property);
    },
  });

  return { client: proxy as unknown as DatabaseClient, calls };
}
