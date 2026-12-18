import { describe, expect, it } from 'vitest';
import {
  DuplicateMigrationError,
  InvalidMigrationNameError,
  MigrationDriftError,
  MissingMigrationError,
  planMigrations,
} from '../../../src/platform/db/migrations';
import type { AppliedMigration, MigrationFile } from '../../../src/platform/db/migrations';

/**
 * Build a migration file. Checksums are literal so fixtures never depend on
 * the `checksum()` implementation under test.
 */
function migrationFile(name: string, checksum = 'aaa'): MigrationFile {
  return { name, checksum, content: '' };
}

/** Build an applied-migration row as the database would report it. */
function appliedMigration(name: string, checksum = 'aaa'): AppliedMigration {
  return { name, checksum };
}

describe('planMigrations ordering', () => {
  it('orders by the numeric prefix rather than lexicographically', () => {
    const plan = planMigrations([migrationFile('10_y.sql'), migrationFile('2_x.sql')], []);

    expect(plan.pending.map((file) => file.name)).toEqual(['2_x.sql', '10_y.sql']);
  });

  it('orders zero-padded names numerically', () => {
    const plan = planMigrations(
      [
        migrationFile('0010_c.sql'),
        migrationFile('0002_a.sql'),
        migrationFile('0009_b.sql'),
      ],
      [],
    );

    expect(plan.pending.map((file) => file.name)).toEqual([
      '0002_a.sql',
      '0009_b.sql',
      '0010_c.sql',
    ]);
  });
});

describe('planMigrations pending set', () => {
  it('excludes applied files while preserving sorted order and reports counts', () => {
    const plan = planMigrations(
      [
        migrationFile('0003_c.sql', 'ccc'),
        migrationFile('0001_a.sql', 'aaa'),
        migrationFile('0002_b.sql', 'bbb'),
      ],
      [appliedMigration('0001_a.sql', 'aaa'), appliedMigration('0003_c.sql', 'ccc')],
    );

    expect(plan.pending.map((file) => file.name)).toEqual(['0002_b.sql']);
    expect(plan.appliedCount).toBe(2);
    expect(plan.totalCount).toBe(3);
  });

  it('returns an empty pending list when every file is applied', () => {
    const plan = planMigrations(
      [migrationFile('0001_a.sql'), migrationFile('0002_b.sql')],
      [appliedMigration('0001_a.sql'), appliedMigration('0002_b.sql')],
    );

    expect(plan.pending).toEqual([]);
    expect(plan.appliedCount).toBe(2);
    expect(plan.totalCount).toBe(2);
  });

  it('returns an empty plan for empty inputs', () => {
    expect(planMigrations([], [])).toEqual({ pending: [], appliedCount: 0, totalCount: 0 });
  });
});

describe('planMigrations consistency checks', () => {
  it('throws MigrationDriftError naming the edited migration', () => {
    let caught: unknown;
    try {
      planMigrations(
        [migrationFile('0001_a.sql', 'aaa')],
        [appliedMigration('0001_a.sql', 'bbb')],
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(MigrationDriftError);
    expect((caught as Error).message).toContain('0001_a.sql');
  });

  it('throws MissingMigrationError naming the applied migration absent from disk', () => {
    let caught: unknown;
    try {
      planMigrations(
        [migrationFile('0001_a.sql', 'aaa')],
        [appliedMigration('0001_a.sql', 'aaa'), appliedMigration('0002_b.sql', 'bbb')],
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(MissingMigrationError);
    expect((caught as Error).message).toContain('0002_b.sql');
  });

  it('throws DuplicateMigrationError for repeated names', () => {
    expect(() =>
      planMigrations(
        [migrationFile('0001_a.sql', 'aaa'), migrationFile('0001_a.sql', 'bbb')],
        [],
      ),
    ).toThrow(DuplicateMigrationError);
  });

  it('throws InvalidMigrationNameError for a name without a numeric prefix', () => {
    expect(() => planMigrations([migrationFile('bootstrap.sql')], [])).toThrow(
      InvalidMigrationNameError,
    );
  });
});
