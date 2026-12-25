import { describe, expect, it } from 'vitest';
import type { HopResponse } from '../../../../src/features/egress/application/ports';
import { bytes, decode, hopResponse } from '../support/broker-fakes';
import { createBrokerHarness, egressRequest } from '../support/broker-harness';
import { expectEgressErrorAsync } from '../support/egress-error';

describe('T-015 overall request timeout', () => {
  it('times out a hanging transport, aborts its signal, and leaks nothing', async () => {
    const secretValue = 'sk-hang-secret-value';
    const harness = createBrokerHarness({
      secrets: { api_key: secretValue },
      limits: { timeoutMs: 100 },
    });
    let capturedSignal: AbortSignal | undefined;
    harness.transport.setHandler((request) => {
      capturedSignal = request.signal;
      return new Promise<HopResponse>((_resolve, reject) => {
        request.signal.addEventListener(
          'abort',
          () => {
            reject(new Error(`fake transport aborted ${secretValue}`));
          },
          { once: true },
        );
      });
    });

    const error = await expectEgressErrorAsync(
      () =>
        harness.broker.send(
          egressRequest({
            method: 'POST',
            url: 'https://allowed.test/hang?token=query-secret-value',
            headers: {
              Authorization: 'Bearer {{secret:api_key}}',
              'X-Body-Secret': 'header-secret-value',
            },
            body: 'body-secret-value',
          }),
        ),
      'TIMEOUT',
    );

    expect(harness.transport.requests).toHaveLength(1);
    expect(capturedSignal?.aborted).toBe(true);
    const sensitive = [
      secretValue,
      'query-secret-value',
      'header-secret-value',
      'body-secret-value',
      'fake transport aborted',
    ];
    for (const value of sensitive) {
      expect(error.message).not.toContain(value);
      for (const message of harness.logger.messages()) {
        expect(message).not.toContain(value);
      }
    }
  });
});

describe('T-016 size caps', () => {
  it('refuses a string request body over maxRequestBytes using UTF-8 byte length', async () => {
    const harness = createBrokerHarness({
      limits: { maxRequestBytes: 5 },
    });

    const error = await expectEgressErrorAsync(
      () =>
        harness.broker.send(
          egressRequest({ method: 'POST', body: 'ééé' }),
        ),
      'BODY_TOO_LARGE',
    );

    expect(harness.transport.requests).toHaveLength(0);
    expect(error.message).not.toContain('ééé');
  });

  it('refuses a byte request body over maxRequestBytes before transport', async () => {
    const harness = createBrokerHarness({
      limits: { maxRequestBytes: 4 },
    });

    await expectEgressErrorAsync(
      () =>
        harness.broker.send(
          egressRequest({
            method: 'POST',
            body: new Uint8Array([1, 2, 3, 4, 5]),
          }),
        ),
      'BODY_TOO_LARGE',
    );

    expect(harness.transport.requests).toHaveLength(0);
  });

  it('allows a request body exactly at maxRequestBytes', async () => {
    const harness = createBrokerHarness({
      limits: { maxRequestBytes: 5 },
    });
    harness.transport.setHandler(() =>
      hopResponse({ status: 200, body: ['ok'] }),
    );

    const response = await harness.broker.send(
      egressRequest({ method: 'POST', body: 'hello' }),
    );

    expect(response.status).toBe(200);
    expect(harness.transport.requests).toHaveLength(1);
    expect(harness.transport.requests[0]?.body).toEqual(bytes('hello'));
  });

  it('aborts and rejects when the streamed final response exceeds maxResponseBytes', async () => {
    const harness = createBrokerHarness({
      limits: { maxResponseBytes: 5 },
    });
    harness.transport.setHandler(() =>
      hopResponse({
        status: 200,
        body: ['leak-', 'payload'],
      }),
    );

    const error = await expectEgressErrorAsync(
      () => harness.broker.send(egressRequest()),
      'RESPONSE_TOO_LARGE',
    );

    expect(harness.transport.requests).toHaveLength(1);
    expect(harness.transport.requests[0]?.signal.aborted).toBe(true);
    expect(error.message).not.toContain('leak-');
    expect(error.message).not.toContain('payload');
  });

  it('allows a streamed response body exactly at maxResponseBytes', async () => {
    const harness = createBrokerHarness({
      limits: { maxResponseBytes: 6 },
    });
    harness.transport.setHandler(() =>
      hopResponse({
        status: 200,
        headers: { 'content-type': 'text/plain' },
        body: ['abc', 'def'],
      }),
    );

    const response = await harness.broker.send(egressRequest());

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('text/plain');
    expect(response.body).toBeInstanceOf(Uint8Array);
    expect(decode(response.body)).toBe('abcdef');
  });

  it('discards an oversized redirect response body and completes the chain', async () => {
    const harness = createBrokerHarness({
      limits: { maxResponseBytes: 4 },
    });
    harness.transport.setHandler((request) =>
      request.url.pathname === '/start'
        ? hopResponse({
            status: 302,
            headers: { location: '/final' },
            body: ['redirect-body-is-much-too-large'],
          })
        : hopResponse({ status: 200, body: ['done'] }),
    );

    const response = await harness.broker.send(
      egressRequest({ url: 'https://allowed.test/start' }),
    );

    expect(response.status).toBe(200);
    expect(decode(response.body)).toBe('done');
    expect(harness.transport.requests).toHaveLength(2);
  });
});
