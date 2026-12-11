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
import { readConfig, type ProfileConfig } from '@/platform/config/profile';
import { exitOnConfigError } from '@/platform/config/fatal';
import { hostedBootNotice } from '@/platform/health';
import { VERSION } from '@/shared/version';
import { InvalidHeartbeatError, resolveHeartbeatMs } from './config';

let heartbeat: NodeJS.Timeout | undefined;

function stop(): void {
  console.log('[beavstead] worker stopping');
  if (heartbeat !== undefined) {
    clearInterval(heartbeat);
    heartbeat = undefined;
  }
  process.exit(0);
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
