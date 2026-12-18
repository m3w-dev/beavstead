import { describe, expect, it } from 'vitest';
import {
  createLogger,
  createTraceId,
  currentTraceId,
  runWithTrace,
} from '../../../src/platform/observability/trace';
import type { LogSink } from '../../../src/platform/observability/trace';
import type { Logger } from '../../../src/shared/observability/logger';

interface LogEntry {
  readonly level: 'info' | 'warn' | 'error';
  readonly message: string;
}

function recordingSink(): { sink: LogSink; entries: LogEntry[] } {
  const entries: LogEntry[] = [];
  return {
    entries,
    sink: {
      info(message) {
        entries.push({ level: 'info', message });
      },
      warn(message) {
        entries.push({ level: 'warn', message });
      },
      error(message) {
        entries.push({ level: 'error', message });
      },
    },
  };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('createTraceId', () => {
  it('T-B4-10 returns a non-empty trace id', () => {
    const traceId = createTraceId();

    expect(typeof traceId).toBe('string');
    expect(traceId.trim().length).toBeGreaterThan(0);
  });
});

describe('runWithTrace', () => {
  it('T-B4-10 respects a supplied trace id and restores the outer context', async () => {
    const { sink } = recordingSink();

    expect(currentTraceId()).toBeUndefined();

    const seen = await runWithTrace(
      ({ traceId, logger }) => {
        expect(traceId).toBe('trace-fixed');
        expect(currentTraceId()).toBe('trace-fixed');
        logger.info('inside');
        return traceId;
      },
      { traceId: 'trace-fixed', sink },
    );

    expect(seen).toBe('trace-fixed');
    expect(currentTraceId()).toBeUndefined();
  });

  it('T-B4-10 generates a non-empty trace id when none is supplied', async () => {
    const { sink, entries } = recordingSink();

    const traceId = await runWithTrace(
      ({ traceId, logger }) => {
        expect(traceId.trim().length).toBeGreaterThan(0);
        expect(currentTraceId()).toBe(traceId);
        logger.info('generated');
        return traceId;
      },
      { sink },
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]?.message).toContain(traceId);
  });

  it('T-B4-10 wraps synchronous operations and restores context afterwards', async () => {
    const { sink } = recordingSink();

    const pending = runWithTrace(
      () => {
        expect(currentTraceId()).toBe('trace-sync');
        return 42;
      },
      { traceId: 'trace-sync', sink },
    );

    expect(pending).toBeInstanceOf(Promise);
    await expect(pending).resolves.toBe(42);
    expect(currentTraceId()).toBeUndefined();
  });

  it('T-B4-10 writes each logger level to the injected sink with the active trace id', async () => {
    const { sink, entries } = recordingSink();

    await runWithTrace(
      ({ logger }) => {
        logger.info('info-message');
        logger.warn('warn-message');
        logger.error('error-message');
      },
      { traceId: 'trace-abc', sink },
    );

    expect(entries.map((entry) => entry.level)).toEqual(['info', 'warn', 'error']);
    expect(entries[0]?.message).toContain('trace-abc');
    expect(entries[0]?.message).toContain('info-message');
    expect(entries[1]?.message).toContain('trace-abc');
    expect(entries[1]?.message).toContain('warn-message');
    expect(entries[2]?.message).toContain('trace-abc');
    expect(entries[2]?.message).toContain('error-message');
  });

  it('T-B4-10 createLogger writes through an injected sink with the active trace id', async () => {
    const { sink, entries } = recordingSink();

    await runWithTrace(
      () => {
        const logger: Logger = createLogger(sink);
        logger.info('direct-message');
      },
      { traceId: 'trace-direct' },
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]?.level).toBe('info');
    expect(entries[0]?.message).toContain('trace-direct');
    expect(entries[0]?.message).toContain('direct-message');
  });

  it('T-B4-10 restores the previous trace context after inner scopes and failures', async () => {
    await runWithTrace(
      async () => {
        expect(currentTraceId()).toBe('trace-outer');

        await runWithTrace(
          () => {
            expect(currentTraceId()).toBe('trace-inner');
          },
          { traceId: 'trace-inner' },
        );
        expect(currentTraceId()).toBe('trace-outer');

        await expect(
          runWithTrace(
            () => {
              expect(currentTraceId()).toBe('trace-failing');
              throw new Error('boom');
            },
            { traceId: 'trace-failing' },
          ),
        ).rejects.toThrow('boom');

        expect(currentTraceId()).toBe('trace-outer');
      },
      { traceId: 'trace-outer' },
    );

    expect(currentTraceId()).toBeUndefined();
  });

  it('T-B4-11 preserves the trace id across awaited boundaries', async () => {
    const gate = deferred();
    const { sink, entries } = recordingSink();

    const pending = runWithTrace(
      async ({ traceId, logger }) => {
        await gate.promise;
        expect(currentTraceId()).toBe(traceId);
        logger.info('after-await');
        return traceId;
      },
      { traceId: 'trace-await', sink },
    );

    gate.resolve();

    await expect(pending).resolves.toBe('trace-await');
    expect(entries).toHaveLength(1);
    expect(entries[0]?.message).toContain('trace-await');
    expect(currentTraceId()).toBeUndefined();
  });

  it('T-B4-28 isolates concurrent async flows and their logs', async () => {
    const releaseAlpha = deferred();
    const releaseBeta = deferred();
    const releaseAlphaAgain = deferred();
    const alphaReachedSecondAwait = deferred();
    const bothStarted = deferred();
    let started = 0;
    const markStarted = () => {
      started += 1;
      if (started === 2) {
        bothStarted.resolve();
      }
    };
    const { sink, entries } = recordingSink();

    const alpha = runWithTrace(
      async ({ traceId, logger }) => {
        logger.info('alpha-before');
        markStarted();
        await releaseAlpha.promise;
        expect(currentTraceId()).toBe(traceId);
        logger.info('alpha-mid');
        alphaReachedSecondAwait.resolve();
        await releaseAlphaAgain.promise;
        expect(currentTraceId()).toBe(traceId);
        logger.info('alpha-end');
        return traceId;
      },
      { traceId: 'trace-alpha', sink },
    );

    const beta = runWithTrace(
      async ({ traceId, logger }) => {
        logger.info('beta-before');
        markStarted();
        await releaseBeta.promise;
        expect(currentTraceId()).toBe(traceId);
        logger.info('beta-mid');
        return traceId;
      },
      { traceId: 'trace-beta', sink },
    );

    await bothStarted.promise;
    releaseAlpha.resolve();
    await alphaReachedSecondAwait.promise;
    releaseBeta.resolve();
    await expect(beta).resolves.toBe('trace-beta');
    releaseAlphaAgain.resolve();
    await expect(alpha).resolves.toBe('trace-alpha');

    const alphaEntries = entries.filter((entry) => entry.message.includes('alpha-'));
    const betaEntries = entries.filter((entry) => entry.message.includes('beta-'));
    expect(alphaEntries).toHaveLength(3);
    expect(betaEntries).toHaveLength(2);
    for (const entry of alphaEntries) {
      expect(entry.message).toContain('trace-alpha');
      expect(entry.message).not.toContain('trace-beta');
    }
    for (const entry of betaEntries) {
      expect(entry.message).toContain('trace-beta');
      expect(entry.message).not.toContain('trace-alpha');
    }
    expect(currentTraceId()).toBeUndefined();
  });
});
