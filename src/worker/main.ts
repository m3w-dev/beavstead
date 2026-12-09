/**
 * Worker entrypoint: the second entrypoint of the single image.
 *
 * Contract:
 * - Resolve configuration; an invalid `PROFILE` or `WORKER_HEARTBEAT_MS` fails
 *   fast with the same wording as the web runtime so both entrypoints behave
 *   identically.
 * - Log a start line, emit the hosted boot notice when applicable, then
 *   heartbeat on `WORKER_HEARTBEAT_MS` (default 30s).
 * - SIGTERM and SIGINT stop the heartbeat and exit 0.
 */
import { readConfig, type ProfileConfig } from '@/lib/config';
import { hostedBootNotice } from '@/lib/health';
import { VERSION } from '@/lib/version';
import { InvalidHeartbeatError, resolveHeartbeatMs } from '@/lib/worker-config';

let heartbeat: NodeJS.Timeout | undefined;

function stop(): void {
  console.log('[beavstead] worker stopping');
  if (heartbeat !== undefined) {
    clearInterval(heartbeat);
    heartbeat = undefined;
  }
  process.exit(0);
}

/**
 * Write a configuration failure to stderr and exit once the write flushes.
 *
 * `process.exit` cannot run immediately after `process.stderr.write`: pipe
 * writes are asynchronous, so exiting synchronously can truncate the line
 * exactly where Docker captures it. The callback runs after the write drains.
 * The returned promise never settles, so awaiting it blocks further boot work.
 */
function exitOnConfigError(detail: string): Promise<never> {
  return new Promise<never>(() => {
    process.stderr.write(`[beavstead] invalid configuration: ${detail}\n`, () => {
      process.exit(1);
    });
  });
}

async function start(): Promise<void> {
  let config: ProfileConfig;
  try {
    // Read the raw environment: validation and error text live in the config module.
    config = readConfig(process.env);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    await exitOnConfigError(detail);
    return;
  }

  let heartbeatMs: number;
  try {
    heartbeatMs = resolveHeartbeatMs(process.env);
  } catch (error) {
    if (!(error instanceof InvalidHeartbeatError)) {
      throw error;
    }
    await exitOnConfigError(error.message);
    return;
  }

  // Register handlers before the start line so a signal arriving immediately
  // after boot is never missed.
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  console.log(
    `[beavstead] worker started (profile=${config.profile}, version=${VERSION})`,
  );

  const notice = hostedBootNotice(config.profile);
  if (notice !== null) {
    console.warn(`[beavstead] ${notice}`);
  }

  // The interval stays ref'd so the process is kept alive.
  heartbeat = setInterval(() => {
    console.log('[beavstead] worker heartbeat');
  }, heartbeatMs);
}

void start();
