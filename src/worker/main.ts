/**
 * Worker entrypoint: the second entrypoint of the single image.
 *
 * Contract:
 * - Resolve configuration; an invalid `PROFILE` fails fast with the same
 *   wording as the web runtime so both entrypoints behave identically.
 * - Log a start line, then heartbeat on `WORKER_HEARTBEAT_MS` (default 30s).
 * - SIGTERM and SIGINT stop the heartbeat and exit 0.
 */
import { readConfig, type ProfileConfig } from '@/lib/config';
import { VERSION } from '@/lib/version';

const DEFAULT_HEARTBEAT_MS = 30_000;

/**
 * Resolve the heartbeat period from the environment.
 *
 * A missing variable uses {@link DEFAULT_HEARTBEAT_MS}; a present value that is
 * not a positive integer is invalid configuration and names the raw value.
 */
function resolveHeartbeatMs(env: NodeJS.ProcessEnv): number {
  const raw = env.WORKER_HEARTBEAT_MS;
  if (raw === undefined) {
    return DEFAULT_HEARTBEAT_MS;
  }

  const parsed = /^[0-9]+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    console.error(
      `[beavstead] invalid configuration: Unsupported WORKER_HEARTBEAT_MS value ${JSON.stringify(raw)}; expected a positive integer`,
    );
    process.exit(1);
  }

  return parsed;
}

let config: ProfileConfig;
try {
  // Read the raw environment: validation and error text live in the config module.
  config = readConfig(process.env);
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  console.error(`[beavstead] invalid configuration: ${detail}`);
  process.exit(1);
}

const heartbeatMs = resolveHeartbeatMs(process.env);

let heartbeat: NodeJS.Timeout | undefined;

function stop(): void {
  console.log('[beavstead] worker stopping');
  if (heartbeat !== undefined) {
    clearInterval(heartbeat);
    heartbeat = undefined;
  }
  process.exit(0);
}

// Register handlers before the start line so a signal arriving immediately
// after boot is never missed.
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

console.log(
  `[beavstead] worker started (profile=${config.profile}, version=${VERSION})`,
);

// The interval stays ref'd so the process is kept alive.
heartbeat = setInterval(() => {
  console.log('[beavstead] worker heartbeat');
}, heartbeatMs);
