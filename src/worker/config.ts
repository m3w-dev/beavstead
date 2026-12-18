/** Heartbeat period used when `WORKER_HEARTBEAT_MS` is not set. */
export const DEFAULT_HEARTBEAT_MS = 30_000;

/**
 * Largest delay `setInterval` accepts without clamping.
 *
 * Node clamps any delay above 2^31 - 1 ms to 1 ms, which would turn a typo
 * into a CPU and log flood, so larger values are rejected as configuration
 * errors instead.
 */
export const MAX_HEARTBEAT_MS = 2_147_483_647;

/**
 * Thrown when `WORKER_HEARTBEAT_MS` cannot be resolved to a usable interval.
 *
 * The original, unmodified raw value is preserved on
 * {@link InvalidHeartbeatError.value} and appears verbatim in
 * {@link InvalidHeartbeatError.message}.
 */
export class InvalidHeartbeatError extends Error {
  /** The raw `WORKER_HEARTBEAT_MS` value that failed validation, exactly as supplied. */
  readonly value: string;

  constructor(value: string) {
    super(
      `Unsupported WORKER_HEARTBEAT_MS value ${JSON.stringify(value)}; expected an integer between 1 and ${MAX_HEARTBEAT_MS}`,
    );
    this.name = 'InvalidHeartbeatError';
    this.value = value;
  }
}

/**
 * Resolve the worker heartbeat period from a raw `WORKER_HEARTBEAT_MS` value.
 *
 * Contract:
 * - `undefined` resolves to {@link DEFAULT_HEARTBEAT_MS}.
 * - A digits-only string that parses to an integer in
 *   `1..{@link MAX_HEARTBEAT_MS}` is returned as that number.
 * - Anything else — including the empty string, surrounding whitespace, a
 *   sign, a decimal, `0`, a non-numeric value, or a value above
 *   {@link MAX_HEARTBEAT_MS} — throws {@link InvalidHeartbeatError} whose
 *   message contains the raw value verbatim. No trimming or normalization is
 *   performed.
 *
 * @param env - A `process.env`-compatible environment object.
 */
export function resolveHeartbeatMs(env: NodeJS.ProcessEnv): number {
  const raw = env.WORKER_HEARTBEAT_MS;
  if (raw === undefined) {
    return DEFAULT_HEARTBEAT_MS;
  }

  if (!/^[0-9]+$/.test(raw)) {
    throw new InvalidHeartbeatError(raw);
  }

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_HEARTBEAT_MS) {
    throw new InvalidHeartbeatError(raw);
  }

  return parsed;
}
