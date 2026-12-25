import { describe, expect, it } from 'vitest';
import type { ResolvedAddress } from '../../../../src/features/egress/application/ports';
import { bytes, decode, hopResponse } from '../support/broker-fakes';
import { createBrokerHarness, egressRequest } from '../support/broker-harness';
import { expectEgressErrorAsync } from '../support/egress-error';

describe('T-017 same-origin redirect handling', () => {
  it.each([301, 302, 303, 307, 308])(
    'follows a same-origin %i redirect to completion',
    async (status) => {
      const harness = createBrokerHarness();
      harness.transport.setHandler((request) =>
        request.url.pathname === '/start'
          ? hopResponse({ status, headers: { location: '/next' } })
          : hopResponse({ status: 200, body: ['done'] }),
      );

      const response = await harness.broker.send(
        egressRequest({ url: 'https://allowed.test/start' }),
      );

      expect(response.status).toBe(200);
      expect(decode(response.body)).toBe('done');
      expect(
        harness.transport.requests.map((request) => request.url.href),
      ).toEqual([
        'https://allowed.test/start',
        'https://allowed.test/next',
      ]);
      expect(harness.transport.requests[1]?.method).toBe('GET');
      expect(harness.transport.requests[1]?.body).toBeUndefined();
    },
  );

  it('follows three redirects within maxRedirects with one pinned resolution', async () => {
    const pin: ResolvedAddress = { address: '93.184.216.34', family: 4 };
    const harness = createBrokerHarness({ addresses: [pin] });
    harness.transport.setHandler((request) => {
      switch (request.url.pathname) {
        case '/0':
          return hopResponse({ status: 301, headers: { location: '/1' } });
        case '/1':
          return hopResponse({ status: 302, headers: { location: '/2' } });
        case '/2':
          return hopResponse({ status: 307, headers: { location: '/3' } });
        default:
          return hopResponse({ status: 200, body: ['final'] });
      }
    });

    const response = await harness.broker.send(
      egressRequest({ url: 'https://allowed.test/0' }),
    );

    expect(response.status).toBe(200);
    expect(decode(response.body)).toBe('final');
    expect(
      harness.transport.requests.map((request) => request.url.pathname),
    ).toEqual(['/0', '/1', '/2', '/3']);
    expect(harness.resolver.hostnames).toEqual(['allowed.test']);
    for (const request of harness.transport.requests) {
      expect(request.pinnedAddress).toEqual(pin);
      expect(request.url.hostname).toBe('allowed.test');
    }
  });

  it('rejects a fourth redirect with REDIRECT_LIMIT_EXCEEDED', async () => {
    const harness = createBrokerHarness();
    let hop = 0;
    harness.transport.setHandler(() => {
      hop += 1;
      return hopResponse({
        status: 302,
        headers: { location: `/hop-${hop + 1}` },
      });
    });

    await expectEgressErrorAsync(
      () => harness.broker.send(egressRequest({ url: 'https://allowed.test/start' })),
      'REDIRECT_LIMIT_EXCEEDED',
    );

    expect(hop).toBe(4);
    expect(harness.transport.requests).toHaveLength(4);
    expect(
      harness.transport.requests.map((request) => request.url.pathname),
    ).toEqual(['/start', '/hop-2', '/hop-3', '/hop-4']);
  });

  it('rejects a same-origin redirect loop with REDIRECT_LIMIT_EXCEEDED', async () => {
    const harness = createBrokerHarness();
    harness.transport.setHandler((request) =>
      hopResponse({
        status: 302,
        headers: {
          location: request.url.pathname === '/a' ? '/b' : '/a',
        },
      }),
    );

    await expectEgressErrorAsync(
      () => harness.broker.send(egressRequest({ url: 'https://allowed.test/a' })),
      'REDIRECT_LIMIT_EXCEEDED',
    );

    expect(
      harness.transport.requests.map((request) => request.url.pathname),
    ).toEqual(['/a', '/b']);
  });

  it('turns POST into GET and drops the body on 303', async () => {
    const harness = createBrokerHarness();
    harness.transport.setHandler((request) =>
      request.url.pathname === '/submit'
        ? hopResponse({ status: 303, headers: { location: '/result' } })
        : hopResponse({ status: 200, body: ['result'] }),
    );

    await harness.broker.send(
      egressRequest({
        method: 'POST',
        url: 'https://allowed.test/submit',
        body: 'payload',
      }),
    );

    const second = harness.transport.requests[1]!;
    expect(second.method).toBe('GET');
    expect(second.body).toBeUndefined();
    expect(second.url.href).toBe('https://allowed.test/result');
  });

  it('keeps HEAD as HEAD and drops the body on 303', async () => {
    const harness = createBrokerHarness();
    harness.transport.setHandler((request) =>
      request.url.pathname === '/head'
        ? hopResponse({ status: 303, headers: { location: '/next' } })
        : hopResponse({ status: 200 }),
    );

    await harness.broker.send(
      egressRequest({ method: 'HEAD', url: 'https://allowed.test/head' }),
    );

    const second = harness.transport.requests[1]!;
    expect(second.method).toBe('HEAD');
    expect(second.body).toBeUndefined();
  });

  it.each([307, 308])(
    'preserves POST method and body across a %i redirect',
    async (status) => {
      const body = bytes('payload');
      const harness = createBrokerHarness();
      harness.transport.setHandler((request) =>
        request.url.pathname === '/submit'
          ? hopResponse({ status, headers: { location: '/next' } })
          : hopResponse({ status: 200, body: ['ok'] }),
      );

      await harness.broker.send(
        egressRequest({
          method: 'POST',
          url: 'https://allowed.test/submit',
          body,
        }),
      );

      const second = harness.transport.requests[1]!;
      expect(second.method).toBe('POST');
      expect(second.body).toEqual(body);
    },
  );

  it.each([301, 302])(
    'turns POST into GET and drops the body on %i',
    async (status) => {
      const harness = createBrokerHarness();
      harness.transport.setHandler((request) =>
        request.url.pathname === '/submit'
          ? hopResponse({ status, headers: { location: '/next' } })
          : hopResponse({ status: 200, body: ['ok'] }),
      );

      await harness.broker.send(
        egressRequest({
          method: 'POST',
          url: 'https://allowed.test/submit',
          body: 'payload',
        }),
      );

      const second = harness.transport.requests[1]!;
      expect(second.method).toBe('GET');
      expect(second.body).toBeUndefined();
    },
  );
});
