import 'server-only';

export type ScopeKind = 'household' | 'personal';

export interface ScopedTable {
  readonly name: string;
  readonly columns: readonly string[];
  readonly scope: ScopeKind;
}

export interface DataScope {
  readonly householdId: string;
  readonly subjectId: string | null;
}

export interface ScopedOrderBy {
  readonly column: string;
  readonly direction?: 'asc' | 'desc';
}

export interface ScopedQueryOptions {
  readonly where?: Readonly<Record<string, unknown>>;
  readonly columns?: readonly string[];
  readonly orderBy?: ScopedOrderBy;
  readonly limit?: number;
}

export interface ValidatedQueryOptions {
  where: Array<[string, unknown]>;
  columns?: string[];
  orderBy?: { column: string; direction: 'asc' | 'desc' };
  limit?: number;
}

export class InvalidScopeDescriptorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidScopeDescriptorError';
  }
}

export class ScopeDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScopeDeniedError';
  }
}

export class ScopeOverrideError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScopeOverrideError';
  }
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const HOUSEHOLD_COLUMN = 'household_id';
export const SUBJECT_COLUMN = 'subject_id';
const SCOPE_COLUMNS = new Set([HOUSEHOLD_COLUMN, SUBJECT_COLUMN]);

function invalid(message: string): never {
  throw new InvalidScopeDescriptorError(message);
}

export function validateScope(scope: DataScope): void {
  const candidate = scope as unknown as {
    householdId?: unknown;
    subjectId?: unknown;
  } | null;
  if (candidate === null || typeof candidate !== 'object') {
    invalid('data scope must be an object');
  }
  if (
    typeof candidate.householdId !== 'string' ||
    candidate.householdId.trim() === ''
  ) {
    invalid('householdId must be a non-empty string');
  }
  if (
    candidate.subjectId !== null &&
    (typeof candidate.subjectId !== 'string' ||
      candidate.subjectId.trim() === '')
  ) {
    invalid('subjectId must be null or a non-empty string');
  }
}

export function validateTable(table: ScopedTable): Set<string> {
  const candidate = table as unknown as {
    name?: unknown;
    columns?: unknown;
    scope?: unknown;
  } | null;
  if (candidate === null || typeof candidate !== 'object') {
    invalid('table descriptor must be an object');
  }
  if (typeof candidate.name !== 'string' || !IDENTIFIER.test(candidate.name)) {
    invalid(`invalid table name: ${String(candidate.name)}`);
  }
  if (!Array.isArray(candidate.columns) || candidate.columns.length === 0) {
    invalid('table columns must be a non-empty array');
  }
  const columns = new Set<string>();
  for (const column of candidate.columns) {
    if (typeof column !== 'string' || !IDENTIFIER.test(column)) {
      invalid(`invalid column name: ${String(column)}`);
    }
    if (columns.has(column)) {
      invalid(`duplicate column: ${column}`);
    }
    columns.add(column);
  }
  if (candidate.scope !== 'household' && candidate.scope !== 'personal') {
    invalid(`invalid scope kind: ${String(candidate.scope)}`);
  }
  if (!columns.has(HOUSEHOLD_COLUMN)) {
    invalid('household scope requires household_id');
  }
  if (candidate.scope === 'personal' && !columns.has(SUBJECT_COLUMN)) {
    invalid('personal scope requires subject_id');
  }
  return columns;
}

function validateColumn(column: unknown, columns: ReadonlySet<string>): void {
  if (typeof column !== 'string' || !IDENTIFIER.test(column)) {
    invalid(`invalid column name: ${String(column)}`);
  }
  if (SCOPE_COLUMNS.has(column)) {
    throw new ScopeOverrideError(`caller cannot set scope column ${column}`);
  }
  if (!columns.has(column)) {
    invalid(`unknown column: ${column}`);
  }
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    invalid(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

export function validateFields(
  value: unknown,
  label: string,
  columns: ReadonlySet<string>,
  allowEmpty: boolean,
): Array<[string, unknown]> {
  const entries = Object.entries(asRecord(value, label));
  if (!allowEmpty && entries.length === 0) {
    invalid(`${label} must not be empty`);
  }
  for (const [column] of entries) {
    validateColumn(column, columns);
  }
  return entries;
}

export function validateOptions(
  columns: ReadonlySet<string>,
  options: ScopedQueryOptions | undefined,
): ValidatedQueryOptions {
  const result: ValidatedQueryOptions = { where: [] };
  if (options === undefined) {
    return result;
  }
  const raw = asRecord(options, 'query options');
  if (raw.where !== undefined) {
    result.where = validateFields(raw.where, 'where', columns, true);
  }
  if (raw.columns !== undefined) {
    if (!Array.isArray(raw.columns) || raw.columns.length === 0) {
      invalid('columns projection must be a non-empty array');
    }
    const seen = new Set<string>();
    result.columns = raw.columns.map((column) => {
      validateColumn(column, columns);
      const name = column as string;
      if (seen.has(name)) {
        invalid(`duplicate column: ${name}`);
      }
      seen.add(name);
      return name;
    });
  }
  if (raw.orderBy !== undefined) {
    const order = asRecord(raw.orderBy, 'orderBy');
    validateColumn(order.column, columns);
    const direction = order.direction ?? 'asc';
    if (direction !== 'asc' && direction !== 'desc') {
      invalid(`invalid order direction: ${String(direction)}`);
    }
    result.orderBy = {
      column: order.column as string,
      direction,
    };
  }
  if (raw.limit !== undefined) {
    if (
      typeof raw.limit !== 'number' ||
      !Number.isInteger(raw.limit) ||
      raw.limit < 0
    ) {
      invalid('limit must be a non-negative integer');
    }
    result.limit = raw.limit;
  }
  return result;
}

export function requireSubject(scope: DataScope): string {
  if (scope.subjectId === null) {
    throw new ScopeDeniedError('personal scope requires a subject id');
  }
  return scope.subjectId;
}

export function assertPersonalScope(
  table: ScopedTable,
  scope: DataScope,
): void {
  if (table.scope === 'personal') {
    requireSubject(scope);
  }
}
