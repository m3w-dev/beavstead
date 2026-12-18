import { readConfig, type ProfileConfig } from '@/platform/config/profile';
import { exitOnConfigError } from '@/platform/config/fatal';
import { hostedBootNotice } from '@/platform/health';

/**
 * Next.js instrumentation hook, invoked once per server runtime at startup.
 *
 * Contract: resolve the profile, obtain `hostedBootNotice`, and emit it with
 * `console.warn` when it is non-null.
 *
 * An invalid `PROFILE` must fail fast: Next catches a thrown `register()` error
 * and continues serving, so the process exits explicitly instead.
 */
export async function register(): Promise<void> {
  let config: ProfileConfig;
  try {
    config = readConfig(process.env);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    await exitOnConfigError(detail);
    return;
  }

  const notice = hostedBootNotice(config.profile);
  if (notice !== null) {
    console.warn(`[beavstead] ${notice}`);
  }
}
