/**
 * Throwaway Postgres database and raw-row helpers for scoped data-access
 * integration tests. Creates only the test-owned `scope_probe` table; core
 * schema tables (including `households`) are never altered or seeded here.
 */

import postgres from 'postgres';
import {
  HOUSEHOLD_A,
  HOUSEHOLD_B,
  ROW_A1,
  ROW_A2,
  ROW_A3,
  ROW_B1,
  SUBJECT_1,
  SUBJECT_2,
} from './scoped-data-access-support';
import type { ProbeRow } from './scoped-data-access-support';
import { runMigrateCli, startPostgresCluster, withSql } from './test-support';

export interface ScopedTestDatabase {
  readonly runScenario: (fn: (sql: postgres.Sql) => Promise<void>) => Promise<void>;
  readonly rawRows: (sql: postgres.Sql) => Promise<ProbeRow[]>;
  readonly rawRowById: (
    sql: postgres.Sql,
    id: string,
  ) => Promise<ProbeRow | undefined>;
  readonly rawRowByLabel: (
    sql: postgres.Sql,
    label: string,
  ) => Promise<ProbeRow | undefined>;
  readonly stop: () => Promise<void>;
}

export async function startScopedTestDatabase(): Promise<ScopedTestDatabase> {
  const cluster = await startPostgresCluster();

  try {
    const databaseUrl = await cluster.createDatabase();
    const migrated = runMigrateCli(databaseUrl);
    if (migrated.status !== 0) {
      throw new Error(`migration failed: ${migrated.stderr}`);
    }

    await withSql(databaseUrl, async (sql) => {
      await sql.unsafe(`
        create table scope_probe (
          id uuid primary key default gen_random_uuid(),
          household_id uuid not null,
          subject_id uuid null,
          label text not null,
          amount integer not null default 0
        )
      `);
    });

    const rawRows = (sql: postgres.Sql): Promise<ProbeRow[]> =>
      sql<ProbeRow[]>`
        select id::text, household_id::text, subject_id::text, label, amount
        from scope_probe
        order by label
      `;

    const rawRowById = async (
      sql: postgres.Sql,
      id: string,
    ): Promise<ProbeRow | undefined> => {
      const rows = await sql<ProbeRow[]>`
        select id::text, household_id::text, subject_id::text, label, amount
        from scope_probe
        where id = ${id}
      `;
      return rows[0];
    };

    const rawRowByLabel = async (
      sql: postgres.Sql,
      label: string,
    ): Promise<ProbeRow | undefined> => {
      const rows = await sql<ProbeRow[]>`
        select id::text, household_id::text, subject_id::text, label, amount
        from scope_probe
        where label = ${label}
      `;
      return rows[0];
    };

    const runScenario = async (
      fn: (sql: postgres.Sql) => Promise<void>,
    ): Promise<void> => {
      await withSql(databaseUrl, async (sql) => {
        await sql`truncate scope_probe`;
        await sql`
          insert into scope_probe (id, household_id, subject_id, label, amount) values
            (${ROW_A1}, ${HOUSEHOLD_A}, ${SUBJECT_1}, 'a-subject-1', 10),
            (${ROW_A2}, ${HOUSEHOLD_A}, ${SUBJECT_2}, 'a-subject-2', 20),
            (${ROW_A3}, ${HOUSEHOLD_A}, null, 'a-household-only', 30),
            (${ROW_B1}, ${HOUSEHOLD_B}, ${SUBJECT_1}, 'b-subject-1', 40)
        `;
        await fn(sql);
      });
    };

    return { runScenario, rawRows, rawRowById, rawRowByLabel, stop: () => cluster.stop() };
  } catch (error) {
    await cluster.stop();
    throw error;
  }
}
