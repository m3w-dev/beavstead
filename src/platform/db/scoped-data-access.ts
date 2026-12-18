import 'server-only';

import type postgres from 'postgres';
import type { DatabaseClient } from './connection';
import {
  assertPersonalScope,
  HOUSEHOLD_COLUMN,
  InvalidScopeDescriptorError,
  requireSubject,
  SUBJECT_COLUMN,
  validateFields,
  validateOptions,
  validateScope,
  validateTable,
} from './scoped-data-access-validation';
import type {
  DataScope,
  ScopedQueryOptions,
  ScopedTable,
  ValidatedQueryOptions,
} from './scoped-data-access-validation';

export {
  InvalidScopeDescriptorError,
  ScopeDeniedError,
  ScopeOverrideError,
} from './scoped-data-access-validation';
export type {
  DataScope,
  ScopeKind,
  ScopedOrderBy,
  ScopedQueryOptions,
  ScopedTable,
} from './scoped-data-access-validation';

export interface ScopedDataAccess {
  select<T = Record<string, unknown>>(
    table: ScopedTable,
    options?: ScopedQueryOptions,
  ): Promise<T[]>;
  insert<T = Record<string, unknown>>(
    table: ScopedTable,
    values: Readonly<Record<string, unknown>>,
  ): Promise<T[]>;
  update<T = Record<string, unknown>>(
    table: ScopedTable,
    where: Readonly<Record<string, unknown>>,
    patch: Readonly<Record<string, unknown>>,
  ): Promise<T[]>;
  delete(
    table: ScopedTable,
    where?: Readonly<Record<string, unknown>>,
  ): Promise<number>;
}

type Fragment = postgres.PendingQuery<postgres.Row[]>;
type QueryValue = postgres.SerializableParameter;

function combineAnd(sql: DatabaseClient, conditions: readonly Fragment[]): Fragment {
  let combined: Fragment | undefined = conditions[0];
  if (combined === undefined) {
    throw new InvalidScopeDescriptorError('at least one condition is required');
  }
  for (let index = 1; index < conditions.length; index += 1) {
    const next = conditions[index];
    if (next !== undefined) {
      combined = sql`${combined} and ${next}`;
    }
  }
  return combined;
}

function buildWhere(
  sql: DatabaseClient,
  table: ScopedTable,
  scope: DataScope,
  where: Array<[string, unknown]>,
): Fragment {
  const conditions: Fragment[] = [
    sql`${sql(HOUSEHOLD_COLUMN)} = ${scope.householdId}`,
  ];
  if (table.scope === 'personal') {
    conditions.push(sql`${sql(SUBJECT_COLUMN)} = ${requireSubject(scope)}`);
  }
  for (const [column, value] of where) {
    conditions.push(
      sql`${sql(column)} = ${value as QueryValue}`,
    );
  }
  return combineAnd(sql, conditions);
}

function buildTail(
  sql: DatabaseClient,
  options: ValidatedQueryOptions,
): Fragment {
  let tail: Fragment | undefined;
  if (options.orderBy !== undefined) {
    const direction = options.orderBy.direction === 'desc' ? sql`desc` : sql`asc`;
    tail = sql`order by ${sql(options.orderBy.column)} ${direction}`;
  }
  if (options.limit !== undefined) {
    tail =
      tail === undefined
        ? sql`limit ${options.limit}`
        : sql`${tail} limit ${options.limit}`;
  }
  return tail ?? sql``;
}

export function createScopedDataAccess(
  sql: DatabaseClient,
  scope: DataScope,
): ScopedDataAccess {
  validateScope(scope);
  const snapshot: DataScope = Object.freeze({
    householdId: scope.householdId,
    subjectId: scope.subjectId,
  });

  return {
    async select<T = Record<string, unknown>>(
      table: ScopedTable,
      options?: ScopedQueryOptions,
    ): Promise<T[]> {
      const columns = validateTable(table);
      const validated = validateOptions(columns, options);
      assertPersonalScope(table, snapshot);

      const selection =
        validated.columns === undefined
          ? sql`*`
          : sql`${sql(validated.columns)}`;
      const where = buildWhere(sql, table, snapshot, validated.where);
      const tail = buildTail(sql, validated);
      const rows = await sql<Record<string, unknown>[]>`
        select ${selection}
        from ${sql(table.name)}
        where ${where}
        ${tail}
      `;
      return rows as unknown as T[];
    },

    async insert<T = Record<string, unknown>>(
      table: ScopedTable,
      values: Readonly<Record<string, unknown>>,
    ): Promise<T[]> {
      const columns = validateTable(table);
      const entries = validateFields(values, 'values', columns, true);
      assertPersonalScope(table, snapshot);

      const row: Record<string, QueryValue> = {
        [HOUSEHOLD_COLUMN]: snapshot.householdId,
      };
      if (table.scope === 'personal') {
        row[SUBJECT_COLUMN] = requireSubject(snapshot);
      }
      for (const [column, value] of entries) {
        row[column] = value as QueryValue;
      }
      const rows = await sql<Record<string, unknown>[]>`
        insert into ${sql(table.name)} ${sql(row)}
        returning *
      `;
      return rows as unknown as T[];
    },

    async update<T = Record<string, unknown>>(
      table: ScopedTable,
      where: Readonly<Record<string, unknown>>,
      patch: Readonly<Record<string, unknown>>,
    ): Promise<T[]> {
      const columns = validateTable(table);
      const whereEntries = validateFields(where, 'where', columns, true);
      const patchEntries = validateFields(patch, 'patch', columns, false);
      assertPersonalScope(table, snapshot);

      const assignments: Record<string, QueryValue> = {};
      for (const [column, value] of patchEntries) {
        assignments[column] = value as QueryValue;
      }
      const scopeFilter = buildWhere(sql, table, snapshot, whereEntries);
      const rows = await sql<Record<string, unknown>[]>`
        update ${sql(table.name)} set ${sql(assignments)}
        where ${scopeFilter}
        returning *
      `;
      return rows as unknown as T[];
    },

    async delete(
      table: ScopedTable,
      where?: Readonly<Record<string, unknown>>,
    ): Promise<number> {
      const columns = validateTable(table);
      const whereEntries =
        where === undefined
          ? []
          : validateFields(where, 'where', columns, true);
      assertPersonalScope(table, snapshot);

      const scopeFilter = buildWhere(sql, table, snapshot, whereEntries);
      const result = await sql`
        delete from ${sql(table.name)}
        where ${scopeFilter}
      `;
      return result.count;
    },
  };
}
