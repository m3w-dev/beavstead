/**
 * Integration-test infrastructure for the Postgres-backed migration runner.
 *
 * This module is imported by `*.test.ts` files but is deliberately not itself
 * a test: Vitest's `include` pattern only picks up `.test.ts`, so nothing here
 * runs during `pnpm test`.
 */

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

/** Repository root, used as the working directory for CLI child processes. */
export const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
);

/** A throwaway Postgres cluster that lives for one test file. */
export interface PostgresCluster {
  /** Temporary root containing the data directory, socket, and log file. */
  readonly base: string;
  /** Loopback port the cluster listens on. */
  readonly port: number;
  /** Create an empty database in this cluster and return its connection URL. */
  createDatabase(): Promise<string>;
  /** Stop the cluster and remove its temporary root. */
  stop(): Promise<void>;
}

/** Result of running the migration CLI as a child process. */
export interface MigrateCliResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Resolve the Postgres binary directory, failing clearly when it is absent. */
function resolvePgBin(): string {
  const pgBin = process.env.BEAVSTEAD_PG_BIN ?? '/usr/lib/postgresql/16/bin';
  const initdbPath = path.join(pgBin, 'initdb');

  if (!fs.existsSync(initdbPath)) {
    throw new Error(
      `PostgreSQL binaries not found: expected initdb at ${initdbPath}. ` +
        'Set BEAVSTEAD_PG_BIN to a directory containing initdb and pg_ctl.',
    );
  }

  return pgBin;
}

/** Ask the OS for a free loopback port by binding to port 0 and closing. */
function freePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        server.close(() => reject(new Error('could not determine a free loopback port')));
        return;
      }

      const { port } = address;
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(port);
      });
    });
  });
}

/** Run a binary and throw a detailed error when it exits non-zero. */
function run(command: string, args: readonly string[]): void {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 30_000 });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim();
    throw new Error(
      `${command} ${args.join(' ')} failed (exit ${result.status ?? 'signal'}): ${detail}`,
    );
  }
}

/**
 * Start one throwaway PostgreSQL cluster for the current test file.
 *
 * The cluster trusts local connections, listens only on loopback, and uses a
 * fresh free port, so multiple test files can run in parallel.
 */
export async function startPostgresCluster(): Promise<PostgresCluster> {
  const pgBin = resolvePgBin();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'beavstead-pg-'));
  const dataDir = path.join(base, 'data');
  const sockDir = path.join(base, 'sock');
  const logFile = path.join(base, 'log');

  try {
    fs.mkdirSync(sockDir, { recursive: true });
    const port = await freePort();

    run(path.join(pgBin, 'initdb'), ['-D', dataDir, '-U', 'postgres', '-A', 'trust']);
    run(path.join(pgBin, 'pg_ctl'), [
      '-D',
      dataDir,
      '-o',
      `-k ${sockDir} -p ${port} -c listen_addresses=127.0.0.1`,
      '-l',
      logFile,
      '-w',
      'start',
    ]);

    let sequence = 0;

    return {
      base,
      port,
      async createDatabase(): Promise<string> {
        const name = `beavstead_test_${process.pid}_${Date.now()}_${sequence}`;
        sequence += 1;

        const admin = postgres(`postgres://postgres@127.0.0.1:${port}/postgres`, { max: 1 });
        try {
          // The name is generated from safe characters and quoted defensively.
          await admin.unsafe(`create database "${name}"`);
        } finally {
          await admin.end({ timeout: 5 });
        }

        return `postgres://postgres@127.0.0.1:${port}/${name}`;
      },
      async stop(): Promise<void> {
        try {
          run(path.join(pgBin, 'pg_ctl'), ['-D', dataDir, '-m', 'fast', '-w', 'stop']);
        } finally {
          fs.rmSync(base, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    fs.rmSync(base, { recursive: true, force: true });
    throw error;
  }
}

/** Run `src/platform/db/migrate.ts` as a child process against a database URL. */
export function runMigrateCli(
  databaseUrl: string,
  migrationsDir?: string,
): MigrateCliResult {
  const result = spawnSync(
    process.execPath,
    ['--conditions=react-server', 'src/platform/db/migrate.ts'],
    {
      cwd: repoRoot,
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        ...(migrationsDir ? { BEAVSTEAD_MIGRATIONS_DIR: migrationsDir } : {}),
      },
      encoding: 'utf8',
      timeout: 30_000,
    },
  );

  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

/** Run a callback with a short-lived Postgres client and close it afterwards. */
export async function withSql<T>(
  databaseUrl: string,
  fn: (sql: postgres.Sql) => Promise<T>,
): Promise<T> {
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    return await fn(sql);
  } finally {
    await sql.end({ timeout: 5 });
  }
}
