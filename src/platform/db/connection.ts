import 'server-only';

import postgres from 'postgres';

/** A Postgres client usable by platform data-access modules. */
export type DatabaseClient = postgres.Sql;

/**
 * Thrown when required database configuration is absent.
 *
 * The names of every missing variable are preserved on
 * {@link MissingDatabaseConfigError.missing} and listed in the message.
 */
export class MissingDatabaseConfigError extends Error {
  /** The names of the missing configuration variables, in discovery order. */
  readonly missing: readonly string[];

  constructor(missing: readonly string[]) {
    super(`missing database configuration: ${missing.join(', ')}`);
    this.name = 'MissingDatabaseConfigError';
    this.missing = missing;
  }
}

/** Environment lookups treat `undefined` and the empty string as absent. */
function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === '' ? undefined : value;
}

/**
 * Resolve the connection string to use for the database.
 *
 * @param env - A `process.env`-compatible environment object.
 */
export function resolveDatabaseUrl(env: NodeJS.ProcessEnv): string {
  const databaseUrl = nonEmpty(env.DATABASE_URL);
  if (databaseUrl !== undefined) {
    return databaseUrl;
  }

  const user = nonEmpty(env.POSTGRES_USER);
  const password = nonEmpty(env.POSTGRES_PASSWORD);
  const db = nonEmpty(env.POSTGRES_DB);

  if (user === undefined || password === undefined || db === undefined) {
    const missing: string[] = [];
    if (user === undefined) {
      missing.push('POSTGRES_USER');
    }
    if (password === undefined) {
      missing.push('POSTGRES_PASSWORD');
    }
    if (db === undefined) {
      missing.push('POSTGRES_DB');
    }
    throw new MissingDatabaseConfigError(missing);
  }

  const host = nonEmpty(env.POSTGRES_HOST) ?? '127.0.0.1';
  const port = nonEmpty(env.POSTGRES_PORT) ?? '5432';

  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(db)}`;
}

/**
 * Create a Postgres client for the given connection string.
 *
 * @param url - Postgres connection string.
 */
export function createClient(url: string): postgres.Sql {
  return postgres(url);
}
