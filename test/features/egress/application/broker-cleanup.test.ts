import { describe, expect, it } from 'vitest';
import type { HopResponse } from '../../../../src/features/egress/application/ports';
import { bytes, hopResponse } from '../support/broker-fakes';
import { createBrokerHarness, egressRequest } from '../support/broker-harness';
import { expectEgressErrorAsync } from '../support/egress-error';

interface TrackedBody {
  readonly body: AsyncIterable<Uint8Array>;
  nextCalls(): number;
  returnCalls(): number;
}

function trackedBody(chunks: readonly unknown[] = []): TrackedBody {
  let index = 0;
  let nextCalls = 0;
  let returnCalls = 0;
  const body: AsyncIterable<Uint8Array> = {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          nextCalls += 1;
          if (index >= chunks.length) {
            return { done: true, value: undefined };
          }
          const value = chunks[index];
          index += 1;
          return { done: false, value: value as Uint8Array };
        },
        async return() {
          returnCalls += 1;
          return { done: true, value: undefined };
        },
      };
    },
  };
  return {
    body,
    nextCalls: () => nextCalls,
    returnCalls: () => returnCalls,
  };
}

function redirectHop(
  location: string,
  tracked: TrackedBody,
): HopResponse {
  return { status: 302, headers: { location }, body: tracked.body };
}

describe('T-040 broker refuses and cleans up hop responses', () => {
  it.each([
    ['cross-origin Location', 'https://other.test/next', 'REDIRECT_NOT_ALLOWED'],
    ['malformed Location', '', 'REDIRECT_NOT_ALLOWED'],
    [
      'secret marker Location',
      'https://allowed.test/next?token={{secret:api_key}}',
      'SECRET_REF_OUTSIDE_HEADERS',
    ],
  ] as const)(
    'aborts the shared signal and releases the body for %s',
    async (_label, location, code) => {
      const harness = createBrokerHarness({
        allowlist: ['https://allowed.test', 'https://other.test'],
      });
      const tracked = trackedBody([bytes('refused-redirect-body')]);
      harness.transport.setHandler(() => redirectHop(location, tracked));

      await expectEgressErrorAsync(
        () =>
          harness.broker.send(
            egressRequest({ url: 'https://allowed.test/start' }),
          ),
        code,
      );

      expect(harness.transport.requests).toHaveLength(1);
      expect(harness.transport.requests[0]?.signal.aborted).toBe(true);
      expect(tracked.returnCalls()).toBeGreaterThanOrEqual(1);
    },
  );

  it('aborts and releases the refused hop on a redirect loop', async () => {
    const harness = createBrokerHarness();
    const bodies: TrackedBody[] = [];
    harness.transport.setHandler((request) => {
      const tracked = trackedBody([bytes('redirect-body')]);
      bodies.push(tracked);
      return redirectHop(
        request.url.pathname === '/a' ? '/b' : '/a',
        tracked,
      );
    });

    await expectEgressErrorAsync(
      () =>
        harness.broker.send(
          egressRequest({ url: 'https://allowed.test/a' }),
        ),
      'REDIRECT_LIMIT_EXCEEDED',
    );

    expect(bodies).toHaveLength(2);
    expect(harness.transport.requests.every((r) => r.signal.aborted)).toBe(
      true,
    );
    expect(bodies[0]?.nextCalls()).toBeGreaterThan(0);
    expect(bodies[1]?.returnCalls()).toBeGreaterThanOrEqual(1);
  });

  it('aborts and releases the refused hop when the redirect limit is exceeded', async () => {
    const harness = createBrokerHarness();
    const bodies: TrackedBody[] = [];
    let hop = 0;
    harness.transport.setHandler(() => {
      hop += 1;
      const tracked = trackedBody([bytes('redirect-body')]);
      bodies.push(tracked);
      return redirectHop(`/hop-${hop + 1}`, tracked);
    });

    await expectEgressErrorAsync(
      () =>
        harness.broker.send(
          egressRequest({ url: 'https://allowed.test/start' }),
        ),
      'REDIRECT_LIMIT_EXCEEDED',
    );

    expect(bodies).toHaveLength(4);
    expect(harness.transport.requests.every((r) => r.signal.aborted)).toBe(
      true,
    );
    for (const previous of bodies.slice(0, 3)) {
      expect(previous.nextCalls()).toBeGreaterThan(0);
    }
    expect(bodies[3]?.returnCalls()).toBeGreaterThanOrEqual(1);
  });

  it('aborts and releases the body when the final response is too large', async () => {
    const harness = createBrokerHarness({ limits: { maxResponseBytes: 5 } });
    const tracked = trackedBody([bytes('123456')]);
    harness.transport.setHandler(() => ({
      status: 200,
      headers: {},
      body: tracked.body,
    }));

    await expectEgressErrorAsync(
      () => harness.broker.send(egressRequest()),
      'RESPONSE_TOO_LARGE',
    );

    expect(harness.transport.requests).toHaveLength(1);
    expect(harness.transport.requests[0]?.signal.aborted).toBe(true);
    expect(tracked.returnCalls()).toBeGreaterThanOrEqual(1);
  });

  it('aborts and releases the body when streaming the final body times out', async () => {
    const harness = createBrokerHarness({ limits: { timeoutMs: 30 } });
    let returnCalls = 0;
    harness.transport.setHandler((request) => ({
      status: 200,
      headers: {},
      body: {
        [Symbol.asyncIterator]() {
          return {
            next() {
              return new Promise<IteratorResult<Uint8Array>>(
                (_resolve, reject) => {
                  const fail = () => reject(new Error('stream aborted'));
                  if (request.signal.aborted) {
                    fail();
                    return;
                  }
                  request.signal.addEventListener('abort', fail, {
                    once: true,
                  });
                },
              );
            },
            async return() {
              returnCalls += 1;
              return { done: true, value: undefined };
            },
          };
        },
      },
    }));

    await expectEgressErrorAsync(
      () => harness.broker.send(egressRequest()),
      'TIMEOUT',
    );

    expect(harness.transport.requests).toHaveLength(1);
    expect(harness.transport.requests[0]?.signal.aborted).toBe(true);
    expect(returnCalls).toBeGreaterThanOrEqual(1);
  });

  it('fails closed on a non-Uint8Array chunk in a redirect response body', async () => {
    const harness = createBrokerHarness();
    const tracked = trackedBody(['not-bytes']);
    harness.transport.setHandler((request) =>
      request.url.pathname === '/start'
        ? redirectHop('/next', tracked)
        : hopResponse({ status: 200, body: ['ok'] }),
    );

    await expectEgressErrorAsync(
      () =>
        harness.broker.send(
          egressRequest({ url: 'https://allowed.test/start' }),
        ),
      'TRANSPORT_ERROR',
    );

    expect(harness.transport.requests).toHaveLength(1);
  });
});
