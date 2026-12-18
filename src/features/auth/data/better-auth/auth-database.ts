import 'server-only';

import { Kysely } from 'kysely';
import { PostgresJSDialect } from 'kysely-postgres-js';
import type postgres from 'postgres';
import { createClient } from '../../../../platform/db/connection';

/** The database clients owned by an auth bundle. */
export interface AuthDatabase {
  /** PostgreSQL client shared by the feature's data adapters. */
  sql: postgres.Sql;
  /** Kysely client wrapped by the Better Auth adapter. */
  kysely: Kysely<any>;
  /** Release both clients. Safe to call more than once. */
  close(): Promise<void>;
}

/**
 * Build the PostgreSQL and Kysely clients for an auth bundle.
 *
 * The returned bundle owns both clients; `close` releases them and is
 * idempotent. If Kysely construction fails, the underlying postgres client is
 * ended before the error is rethrown.
 */
export async function createAuthDatabase(
  databaseUrl: string,
): Promise<AuthDatabase> {
  const sql = createClient(databaseUrl);

  let kysely: Kysely<any> | undefined;
  let closed = false;

  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;

    if (kysely !== undefined) {
      // Kysely's PostgresJS driver ends the underlying postgres client.
      await kysely.destroy();
      return;
    }

    await sql.end({ timeout: 5 });
  };

  try {
    const client = new Kysely<any>({
      dialect: new PostgresJSDialect({ postgres: sql }),
    });
    kysely = client;

    return { sql, kysely: client, close };
  } catch (error) {
    await close();
    throw error;
  }
}
