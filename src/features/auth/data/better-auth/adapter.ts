import 'server-only';

import type { DBAdapter, DBTransactionAdapter } from 'better-auth';
import {
  hashField,
  hashWhere,
  resolveOptions,
  unhashRow,
  unhashRows,
  type AnyRecord,
  type CreateParams,
  type ResolvedAdapterOptions,
  type SessionTokenAdapterOptions,
} from './session-token-mapping';

export type { SessionTokenAdapterOptions } from './session-token-mapping';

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
