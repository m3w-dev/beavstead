import 'server-only';

import type postgres from 'postgres';
import { createClient } from './connection.ts';
import {
  loadMigrations,
  planMigrations,
  MIGRATION_LOCK_KEY,
} from './migrations.ts';
import type { AppliedMigration } from './migrations.ts';

export interface RunMigrationsOptions {
  readonly databaseUrl: string;
  readonly migrationsDir?: URL | string;
  /** Optional per-migration progress sink; called before each file is applied. */
  readonly log?: (message: string) => void;
}

export interface RunMigrationsResult {
  /** Names of the migrations applied in this run, in order. */
  readonly applied: readonly string[];
  /** Number already present in the ledger before this run. */
  readonly alreadyApplied: number;
  /** Total migration files discovered on disk. */
  readonly totalCount: number;
}

/** Raised when another process holds the migration advisory lock. */
export class MigrationLockError extends Error {
  readonly lockKey: number;
  constructor(lockKey: number) {
    super(`another migration is running: advisory lock ${lockKey} is held`);
    this.name = 'MigrationLockError';
    this.lockKey = lockKey;
  }
}

/** Raised when a migration file fails while being applied. */
export class MigrationApplyError extends Error {
  readonly migrationName: string;
  constructor(migrationName: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`migration "${migrationName}" failed: ${detail}`, { cause });
    this.name = 'MigrationApplyError';
    this.migrationName = migrationName;
  }
}

/** Ledger row shape read back from `core_migrations`. */
interface LedgerRow {
  readonly name: string;
  readonly checksum: string;
}

/**
 * Apply every outstanding migration, in order, under a session advisory lock.
 *
 * The whole run happens on one reserved connection so the lock and any
 * migration transactions stay on the same session. Planning (drift, missing,
 * and duplicate detection) happens before any migration transaction begins, so
 * a rejected run leaves no partial migration DDL behind. (The bootstrap
 * `core_migrations` ledger may already have been created; that is expected.)
 *
 * @param options - Connection string, optional migrations directory, log sink.
 */
export async function runMigrations(
  options: RunMigrationsOptions,
): Promise<RunMigrationsResult> {
  const sql = createClient(options.databaseUrl);
  let conn: postgres.ReservedSql | undefined;
  let lockAcquired = false;

  try {
    conn = await sql.reserve();

    const lockRows = await conn<{ locked: boolean }[]>`
      select pg_try_advisory_lock(${MIGRATION_LOCK_KEY}) as locked
    `;
    if (lockRows[0]?.locked !== true) {
      throw new MigrationLockError(MIGRATION_LOCK_KEY);
    }
    lockAcquired = true;

    const ledgerRows = await conn<{ present: boolean }[]>`
      select to_regclass('core_migrations') is not null as present
    `;
    if (ledgerRows[0]?.present !== true) {
      await conn.unsafe(
        'create table core_migrations (name text primary key, checksum text not null, applied_at timestamptz not null default now())',
      );
    }

    const rows = await conn<LedgerRow[]>`
      select name, checksum from core_migrations order by name
    `;
    const applied: AppliedMigration[] = rows.map((row) => ({
      name: row.name,
      checksum: row.checksum,
    }));

    const files = loadMigrations(
      options.migrationsDir ?? new URL('./migrations/', import.meta.url),
    );
    const plan = planMigrations(files, applied);

    const appliedNow: string[] = [];
    for (const file of plan.pending) {
      options.log?.(`applying ${file.name}`);
      await conn.unsafe('begin');
      try {
        await conn.unsafe(file.content);
        await conn`
          insert into core_migrations (name, checksum)
          values (${file.name}, ${file.checksum})
        `;
        await conn.unsafe('commit');
      } catch (error) {
        try {
          await conn.unsafe('rollback');
        } catch {
          // Never let a failed rollback mask the migration's own error.
        }
        throw new MigrationApplyError(file.name, error);
      }
      appliedNow.push(file.name);
    }

    return {
      applied: appliedNow,
      alreadyApplied: plan.appliedCount,
      totalCount: plan.totalCount,
    };
  } finally {
    if (conn !== undefined) {
      if (lockAcquired) {
        try {
          await conn`select pg_advisory_unlock(${MIGRATION_LOCK_KEY})`;
        } catch {
          // Cleanup failures must not mask the original error.
        }
      }
      try {
        conn.release();
      } catch {
        // A throwing release must not skip closing the client.
      }
    }

    try {
      await sql.end({ timeout: 5 });
    } catch {
      // Cleanup failures must not mask the original error.
    }
  }
}
