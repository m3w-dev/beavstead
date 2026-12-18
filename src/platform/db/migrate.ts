// Node runs this file directly, so the explicit `.ts` extensions are required;
// `allowImportingTsExtensions` in tsconfig permits them.

import 'server-only';

import { resolveDatabaseUrl } from './connection.ts';
import { runMigrations } from './runner.ts';

async function main(): Promise<void> {
  const databaseUrl = resolveDatabaseUrl(process.env);
  // Override/test seam: lets callers point the runner at another migrations directory.
  const migrationsDir = process.env.BEAVSTEAD_MIGRATIONS_DIR;
  const result = await runMigrations({ databaseUrl, migrationsDir });
  console.log(
    `[beavstead] migrations: ${result.applied.length} applied, ${result.alreadyApplied} already present`,
  );
}

main().catch((error) => {
  const detail = error instanceof Error ? error.message : String(error);
  console.error(`[beavstead] migration failed: ${detail}`);
  process.exitCode = 1;
});
