import { readConfig, type ProfileConfig } from '@/lib/config';
import { hostedBootNotice } from '@/lib/health';

/**
 * Write a configuration failure to stderr and exit once the write flushes.
 *
 * `process.exit` cannot run immediately after `process.stderr.write`: pipe
 * writes are asynchronous, so exiting synchronously can truncate the line
 * exactly where Docker captures it. The callback runs after the write drains.
 * The returned promise never settles, so awaiting it blocks `register()`.
 */
function exitOnConfigError(detail: string): Promise<never> {
  return new Promise<never>(() => {
    process.stderr.write(`[beavstead] invalid configuration: ${detail}\n`, () => {
      process.exit(1);
    });
  });
}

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
