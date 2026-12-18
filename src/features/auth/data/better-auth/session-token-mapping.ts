import 'server-only';

import type { Where } from 'better-auth';
import { hashToken } from '../crypto/token-service';

/** Options selecting which model and field hold a hashed session token. */
export interface SessionTokenAdapterOptions {
  /** Model whose token field should be hashed. Defaults to `session`. */
  model?: string;
  /** Field holding the token. Defaults to `token`. */
  field?: string;
}

/** Fully resolved model/field pair used by the adapter wrapper. */
export interface ResolvedAdapterOptions {
  model: string;
  field: string;
}

export type AnyRecord = Record<string, unknown>;

export type CreateParams<T extends Record<string, any>, R> = {
  model: string;
  data: Omit<T, 'id'>;
  select?: string[] | undefined;
  forceAllowId?: boolean | undefined;
};

const DEFAULT_MODEL = 'session';
const DEFAULT_FIELD = 'token';

export function resolveOptions(
  options: SessionTokenAdapterOptions = {},
): ResolvedAdapterOptions {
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

export function hashWhere(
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

export function hashField(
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

export function unhashRow<T>(
  row: T,
  field: string,
  knownRaw: Map<string, string>,
): T {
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

export function unhashRows<T>(
  rows: T[],
  field: string,
  knownRaw: Map<string, string>,
): T[] {
  return rows.map((row) => unhashRow(row, field, knownRaw));
}
