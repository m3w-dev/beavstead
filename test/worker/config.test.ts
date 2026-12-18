import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HEARTBEAT_MS,
  InvalidHeartbeatError,
  MAX_HEARTBEAT_MS,
  resolveHeartbeatMs,
} from '../../src/worker/config';

/**
 * `resolveHeartbeatMs` only inspects `WORKER_HEARTBEAT_MS`; Next's ambient
 * types additionally require `NODE_ENV`, so provided environments must
 * include it. (Mirrors `platform/config/profile.test.ts`.)
 */
function processEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { NODE_ENV: 'test', ...overrides };
}

describe('heartbeat constants', () => {
  it('defaults to 30 seconds when unconfigured', () => {
    expect(DEFAULT_HEARTBEAT_MS).toBe(30_000);
  });

  it('caps the interval at the largest value setInterval accepts', () => {
    expect(MAX_HEARTBEAT_MS).toBe(2_147_483_647);
  });
});

describe('resolveHeartbeatMs', () => {
  it('returns the default when WORKER_HEARTBEAT_MS is unset', () => {
    expect(resolveHeartbeatMs(processEnv())).toBe(DEFAULT_HEARTBEAT_MS);
  });

  it('parses digits-only values, including the boundaries', () => {
    expect(resolveHeartbeatMs(processEnv({ WORKER_HEARTBEAT_MS: '50' }))).toBe(50);
    expect(resolveHeartbeatMs(processEnv({ WORKER_HEARTBEAT_MS: '1' }))).toBe(1);
    expect(
      resolveHeartbeatMs(processEnv({ WORKER_HEARTBEAT_MS: String(MAX_HEARTBEAT_MS) })),
    ).toBe(MAX_HEARTBEAT_MS);
  });

  // Each rejected form must surface the original, unmodified value so operators
  // can see exactly what they typed.
  it.each(['0', '-1', '1.5', 'abc', '', ' 50', '50 ', '1e3', '0x10'])(
    'rejects %j with InvalidHeartbeatError carrying the raw value',
    (raw) => {
      let caught: unknown;
      try {
        resolveHeartbeatMs(processEnv({ WORKER_HEARTBEAT_MS: raw }));
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(InvalidHeartbeatError);
      const error = caught as InvalidHeartbeatError;
      expect(error.value).toBe(raw);
      // `JSON.stringify` keeps the assertion meaningful for the empty string,
      // where a bare `toContain('')` would be vacuously true.
      expect(error.message).toContain(JSON.stringify(raw));
      expect(error.message).toContain(raw);
    },
  );

  // Regression guard: Node clamps any setInterval delay above 2^31 - 1 to 1 ms,
  // so a value one past the maximum would become a CPU/log flood rather than a
  // slow heartbeat. It must be rejected, not silently clamped.
  it('rejects a value just above the setInterval maximum', () => {
    const raw = '2147483648';
    // Independent of MAX_HEARTBEAT_MS: this is exactly 2^31, the first delay
    // Node clamps to 1 ms.
    expect(Number(raw)).toBe(2 ** 31);

    let caught: unknown;
    try {
      resolveHeartbeatMs(processEnv({ WORKER_HEARTBEAT_MS: raw }));
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(InvalidHeartbeatError);
    const error = caught as InvalidHeartbeatError;
    expect(error.value).toBe(raw);
    expect(error.message).toContain(JSON.stringify(raw));
  });
});
