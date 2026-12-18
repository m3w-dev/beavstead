/**
 * Migration discovery and planning.
 *
 * The migration runner compares SQL files on disk with the rows recorded in
 * the database so it can apply only what is outstanding, while refusing to
 * proceed when history is inconsistent.
 */

import 'server-only';

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** A migration file discovered on disk. */
export interface MigrationFile {
  /** File name, including the numeric prefix and `.sql` extension. */
  readonly name: string;
  /** Content digest used to detect edits to already-applied migrations. */
  readonly checksum: string;
  /** Raw SQL content of the file. */
  readonly content: string;
}

/** A migration already recorded as applied in the database. */
export interface AppliedMigration {
  /** Recorded file name. */
  readonly name: string;
  /** Recorded content digest at the time the migration was applied. */
  readonly checksum: string;
}

/** The set of migrations still to apply, plus progress counts. */
export interface MigrationPlan {
  /** Migrations that have not been applied yet, in application order. */
  readonly pending: readonly MigrationFile[];
  /** Number of migrations already applied. */
  readonly appliedCount: number;
  /** Total number of migrations discovered on disk. */
  readonly totalCount: number;
}

/**
 * Advisory lock key used to serialize migration runs across processes.
 *
 * Chosen as a fixed, project-specific integer so concurrent runners contend on
 * the same lock.
 */
export const MIGRATION_LOCK_KEY = 8347;

/** Base class for every error raised while planning migrations. */
export class MigrationPlanError extends Error {}

/** Raised when an applied migration's recorded checksum no longer matches disk. */
export class MigrationDriftError extends MigrationPlanError {
  constructor(name: string) {
    super(`migration "${name}" changed after it was applied`);
    this.name = 'MigrationDriftError';
  }
}

/** Raised when the database records a migration that is missing from disk. */
export class MissingMigrationError extends MigrationPlanError {
  constructor(name: string) {
    super(`applied migration "${name}" is missing from disk`);
    this.name = 'MissingMigrationError';
  }
}

/** Raised when more than one file shares the same migration name. */
export class DuplicateMigrationError extends MigrationPlanError {
  constructor(name: string) {
    super(`duplicate migration "${name}"`);
    this.name = 'DuplicateMigrationError';
  }
}

/** Raised when a file name does not match the expected migration pattern. */
export class InvalidMigrationNameError extends MigrationPlanError {
  constructor(name: string) {
    super(`migration name "${name}" must begin with a numeric prefix`);
    this.name = 'InvalidMigrationNameError';
  }
}

/** Raised when a pending migration sorts before an already-applied migration. */
export class OutOfOrderMigrationError extends MigrationPlanError {
  constructor(name: string, appliedName: string) {
    super(`pending migration "${name}" is ordered before applied migration "${appliedName}"`);
    this.name = 'OutOfOrderMigrationError';
  }
}

/**
 * Read the numeric prefix that determines a migration's application order.
 *
 * @param name - Migration file name.
 */
function numericPrefix(name: string): number {
  const match = /^(\d+)/.exec(name);
  const digits = match?.[1];

  if (digits === undefined) {
    throw new InvalidMigrationNameError(name);
  }

  return Number.parseInt(digits, 10);
}

/**
 * Order migration names by numeric prefix, breaking ties by name.
 *
 * @param a - First migration name.
 * @param b - Second migration name.
 */
function compareMigrationNames(a: string, b: string): number {
  const difference = numericPrefix(a) - numericPrefix(b);
  return difference !== 0 ? difference : a.localeCompare(b);
}

/**
 * Compute the content digest for a migration file.
 *
 * @param content - Raw SQL content.
 */
export function checksum(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Discover and order the migration files in a directory.
 *
 * @param dir - Directory to read, as a file URL or filesystem path.
 */
export function loadMigrations(dir: URL | string): MigrationFile[] {
  const directory = typeof dir === 'string' ? dir : fileURLToPath(dir);

  return readdirSync(directory)
    .filter((name) => name.endsWith('.sql'))
    .sort(compareMigrationNames)
    .map((name) => {
      const content = readFileSync(join(directory, name), 'utf8');
      return { name, checksum: checksum(content), content };
    });
}

/**
 * Reconcile files on disk with migrations already applied.
 *
 * @param files - Migration files discovered on disk, in application order.
 * @param applied - Migrations already recorded as applied.
 */
export function planMigrations(
  files: readonly MigrationFile[],
  applied: readonly AppliedMigration[],
): MigrationPlan {
  // Validate every name up front: a single file never reaches the comparator.
  for (const file of files) {
    numericPrefix(file.name);
  }

  const sorted = [...files].sort((a, b) => compareMigrationNames(a.name, b.name));

  const names = new Set<string>();
  for (const file of sorted) {
    if (names.has(file.name)) {
      throw new DuplicateMigrationError(file.name);
    }
    names.add(file.name);
  }

  const appliedByName = new Map(applied.map((row) => [row.name, row]));

  for (const file of sorted) {
    const record = appliedByName.get(file.name);
    if (record !== undefined && record.checksum !== file.checksum) {
      throw new MigrationDriftError(file.name);
    }
  }

  for (const row of applied) {
    if (!names.has(row.name)) {
      throw new MissingMigrationError(row.name);
    }
  }

  const highestApplied = applied.reduce<AppliedMigration | undefined>((highest, row) => {
    if (highest === undefined || numericPrefix(row.name) > numericPrefix(highest.name)) {
      return row;
    }
    return highest;
  }, undefined);

  if (highestApplied !== undefined) {
    const highestPrefix = numericPrefix(highestApplied.name);
    for (const file of sorted) {
      if (!appliedByName.has(file.name) && numericPrefix(file.name) < highestPrefix) {
        throw new OutOfOrderMigrationError(file.name, highestApplied.name);
      }
    }
  }

  return {
    pending: sorted.filter((file) => !appliedByName.has(file.name)),
    appliedCount: applied.length,
    totalCount: files.length,
  };
}
