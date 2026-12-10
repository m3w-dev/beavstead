import type { DBAdapter, DBTransactionAdapter, Where } from 'better-auth';
import { hashToken } from './tokens';

/** Options selecting which model and field hold a hashed session token. */
export interface SessionTokenAdapterOptions {
  /** Model whose token field should be hashed. Defaults to `session`. */
  model?: string;
  /** Field holding the token. Defaults to `token`. */
  field?: string;
}

interface ResolvedAdapterOptions {
  model: string;
  field: string;
}

type AnyRecord = Record<string, unknown>;

type CreateParams<T extends Record<string, any>, R> = {
  model: string;
  data: Omit<T, 'id'>;
  select?: string[] | undefined;
  forceAllowId?: boolean | undefined;
};

const DEFAULT_MODEL = 'session';
const DEFAULT_FIELD = 'token';

function resolveOptions(options: SessionTokenAdapterOptions = {}): ResolvedAdapterOptions {
  return {
    model: options.model ?? DEFAULT_MODEL,
    field: options.field ?? DEFAULT_FIELD,
  };
}

function rememberToken(knownRaw: Map<string, string>, raw: string): string {
  const hashed = hashToken(raw);
  knownRaw.set(hashed, raw);
  return hashed;
}

function hashWhere(
  where: Where[] | undefined,
  field: string,
  knownRaw: Map<string, string>,
): Where[] | undefined {
  if (where === undefined) {
    return undefined;
  }

  return where.map((clause) => {
    if (clause.field !== field) {
      return clause;
    }

    const value = clause.value;
    if (typeof value === 'string') {
      return { ...clause, value: rememberToken(knownRaw, value) };
    }

    if (Array.isArray(value)) {
      const hashed = value.map((item) =>
        typeof item === 'string' ? rememberToken(knownRaw, item) : item,
      );
      // Every non-hashed element was already a valid `Where` value.
      return { ...clause, value: hashed as Where['value'] };
    }

    return clause;
  });
}

function hashField(
  data: AnyRecord,
  field: string,
  knownRaw: Map<string, string>,
): AnyRecord {
  if (!Object.prototype.hasOwnProperty.call(data, field)) {
    return data;
  }

  const value = data[field];
  if (typeof value !== 'string') {
    return data;
  }

  return { ...data, [field]: rememberToken(knownRaw, value) };
}

function unhashRow<T>(row: T, field: string, knownRaw: Map<string, string>): T {
  if (row === null || typeof row !== 'object') {
    return row;
  }

  const record = row as AnyRecord;
  const value = record[field];
  if (typeof value !== 'string') {
    return row;
  }

  const raw = knownRaw.get(value);
  if (raw === undefined || raw === value) {
    return row;
  }

  return { ...record, [field]: raw } as T;
}

function unhashRows<T>(rows: T[], field: string, knownRaw: Map<string, string>): T[] {
  return rows.map((row) => unhashRow(row, field, knownRaw));
}

/**
 * Wrap a database adapter so the token field of the session model is stored as
 * a SHA-256 hash while callers observe the raw token.
 */
export function wrapSessionTokenAdapter(
  adapter: DBAdapter,
  options: SessionTokenAdapterOptions = {},
): DBAdapter {
  const resolved = resolveOptions(options);
  const wrapped = wrapTransactionAdapter(adapter, resolved);

  return {
    ...wrapped,
    transaction: <R>(
      callback: (trx: DBTransactionAdapter) => Promise<R>,
    ): Promise<R> =>
      adapter.transaction((trx) => callback(wrapTransactionAdapter(trx, resolved))),
  };
}

function wrapTransactionAdapter(
  adapter: DBTransactionAdapter,
  { model, field }: ResolvedAdapterOptions,
): DBTransactionAdapter {
  const isTarget = (candidate: string): boolean => candidate === model;

  return {
    ...adapter,
    id: adapter.id,
    options: adapter.options,
    createSchema: adapter.createSchema?.bind(adapter),
    consumeOne: <T>(input: Parameters<DBTransactionAdapter['consumeOne']>[0]): Promise<T | null> =>
      adapter.consumeOne<T>(input),
    incrementOne: <T>(
      input: Parameters<DBTransactionAdapter['incrementOne']>[0],
    ): Promise<T | null> => adapter.incrementOne<T>(input),

    create: async <T extends Record<string, any>, R = T>(
      input: CreateParams<T, R>,
    ): Promise<R> => {
      if (!isTarget(input.model)) {
        return adapter.create<T, R>(input);
      }

      const knownRaw = new Map<string, string>();
      const data = hashField(input.data as AnyRecord, field, knownRaw);
      const row = await adapter.create<T, R>({
        ...input,
        data: data as unknown as Omit<T, 'id'>,
      });
      return unhashRow(row, field, knownRaw);
    },

    findOne: async <T>(
      input: Parameters<DBTransactionAdapter['findOne']>[0],
    ): Promise<T | null> => {
      if (!isTarget(input.model)) {
        return adapter.findOne<T>(input);
      }

      const knownRaw = new Map<string, string>();
      const where = hashWhere(input.where, field, knownRaw) ?? [];
      const row = await adapter.findOne<T>({ ...input, where });
      return unhashRow(row, field, knownRaw);
    },

    // Only tokens seen in this call's `where` clause are known to this wrapper,
    // so `unhashRow` can translate those stored hashes back to raw tokens. A
    // `findMany` selecting by user (such as list-sessions) therefore returns
    // stored hashes; `/list-sessions` stays disabled until BEAV-13 provides
    // id-based revocation.
    findMany: async <T>(
      input: Parameters<DBTransactionAdapter['findMany']>[0],
    ): Promise<T[]> => {
      if (!isTarget(input.model)) {
        return adapter.findMany<T>(input);
      }

      const knownRaw = new Map<string, string>();
      const where = hashWhere(input.where, field, knownRaw);
      const rows = await adapter.findMany<T>({ ...input, where });
      return unhashRows(rows, field, knownRaw);
    },

    count: (input: Parameters<DBTransactionAdapter['count']>[0]): Promise<number> => {
      if (!isTarget(input.model)) {
        return adapter.count(input);
      }

      const knownRaw = new Map<string, string>();
      const where = hashWhere(input.where, field, knownRaw);
      return adapter.count({ ...input, where });
    },

    update: async <T>(
      input: Parameters<DBTransactionAdapter['update']>[0],
    ): Promise<T | null> => {
      if (!isTarget(input.model)) {
        return adapter.update<T>(input);
      }

      const knownRaw = new Map<string, string>();
      const where = hashWhere(input.where, field, knownRaw) ?? [];
      const update = hashField(input.update as AnyRecord, field, knownRaw);
      const row = await adapter.update<T>({ ...input, where, update });
      return unhashRow(row, field, knownRaw);
    },

    updateMany: (input: Parameters<DBTransactionAdapter['updateMany']>[0]): Promise<number> => {
      if (!isTarget(input.model)) {
        return adapter.updateMany(input);
      }

      const knownRaw = new Map<string, string>();
      const where = hashWhere(input.where, field, knownRaw) ?? [];
      const update = hashField(input.update as AnyRecord, field, knownRaw);
      return adapter.updateMany({ ...input, where, update });
    },

    delete: <_T>(input: Parameters<DBTransactionAdapter['delete']>[0]): Promise<void> => {
      if (!isTarget(input.model)) {
        return adapter.delete(input);
      }

      const knownRaw = new Map<string, string>();
      const where = hashWhere(input.where, field, knownRaw) ?? [];
      return adapter.delete({ ...input, where });
    },

    deleteMany: (input: Parameters<DBTransactionAdapter['deleteMany']>[0]): Promise<number> => {
      if (!isTarget(input.model)) {
        return adapter.deleteMany(input);
      }

      const knownRaw = new Map<string, string>();
      const where = hashWhere(input.where, field, knownRaw) ?? [];
      return adapter.deleteMany({ ...input, where });
    },
  };
}
