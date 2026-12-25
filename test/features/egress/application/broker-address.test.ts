import { describe, expect, it } from 'vitest';
import type { ResolvedAddress } from '../../../../src/features/egress/application/ports';
import { decode, hopResponse } from '../support/broker-fakes';
import { createBrokerHarness, egressRequest } from '../support/broker-harness';
import { expectEgressErrorAsync } from '../support/egress-error';

describe('T-033 SSRF private resolution refusal', () => {
  const cases: ReadonlyArray<readonly [string, string, 4 | 6]> = [
    ['private IPv4', '10.0.0.7', 4],
    ['loopback IPv4', '127.0.0.2', 4],
    ['link-local metadata IPv4', '169.254.169.254', 4],
    ['private IPv6', 'fd00::1', 6],
    ['loopback IPv6', '::1', 6],
    ['IPv4-mapped IPv6', '::ffff:93.184.216.34', 6],
  ];

  it.each(cases)(
    'refuses an allowlisted host resolving to %s (%s)',
    async (_label, address, family) => {
      const harness = createBrokerHarness({
        allowlist: ['https://allowed.test'],
        addresses: [{ address, family }],
      });

      const error = await expectEgressErrorAsync(
        () =>
          harness.broker.send(
            egressRequest({ url: 'https://allowed.test/resource' }),
          ),
        'ADDRESS_DENIED',
      );

      expect(harness.transport.requests).toHaveLength(0);
      expect(harness.resolver.hostnames).toEqual(['allowed.test']);
      expect(error.message).not.toContain(address);
    },
  );
});

describe('T-034 address pinning and single resolution', () => {
  it('pins the first resolved public address and preserves the request hostname', async () => {
    const pin: ResolvedAddress = { address: '93.184.216.34', family: 4 };
    const backup: ResolvedAddress = { address: '1.1.1.1', family: 4 };
    const harness = createBrokerHarness({ addresses: [pin, backup] });
    harness.transport.setHandler(() =>
      hopResponse({ status: 200, body: ['ok'] }),
    );

    await harness.broker.send(
      egressRequest({ url: 'https://allowed.test/path?x=1' }),
    );

    expect(harness.resolver.hostnames).toEqual(['allowed.test']);
    expect(harness.transport.requests).toHaveLength(1);
    const sent = harness.transport.requests[0]!;
    expect(sent.pinnedAddress).toEqual(pin);
    expect(sent.url.hostname).toBe('allowed.test');
    expect(sent.url.href).toBe('https://allowed.test/path?x=1');
  });

  it('resolves only once and reuses the pinned address across redirects', async () => {
    const pin: ResolvedAddress = { address: '93.184.216.34', family: 4 };
    const harness = createBrokerHarness();
    let resolveCalls = 0;
    harness.resolver.setHandler(() => {
      resolveCalls += 1;
      if (resolveCalls > 1) {
        throw new Error('resolver must not be called again');
      }
      return [pin];
    });
    harness.transport.setHandler((request) =>
      request.url.pathname === '/start'
        ? hopResponse({ status: 302, headers: { location: '/next' } })
        : hopResponse({ status: 200, body: ['done'] }),
    );

    const response = await harness.broker.send(
      egressRequest({ url: 'https://allowed.test/start' }),
    );

    expect(decode(response.body)).toBe('done');
    expect(harness.resolver.hostnames).toEqual(['allowed.test']);
    expect(resolveCalls).toBe(1);
    expect(harness.transport.requests).toHaveLength(2);
    for (const request of harness.transport.requests) {
      expect(request.pinnedAddress).toEqual(pin);
      expect(request.url.hostname).toBe('allowed.test');
    }
  });
});

describe('T-035 mixed public and private resolution answers', () => {
  const cases: ReadonlyArray<readonly [string, readonly ResolvedAddress[]]> = [
    [
      'public then private',
      [
        { address: '93.184.216.34', family: 4 },
        { address: '10.0.0.7', family: 4 },
      ],
    ],
    [
      'private then public',
      [
        { address: '127.0.0.1', family: 4 },
        { address: '93.184.216.34', family: 4 },
      ],
    ],
  ];

  it.each(cases)(
    'refuses resolver answers containing a private address (%s)',
    async (_label, addresses) => {
      const harness = createBrokerHarness({ addresses });

      const error = await expectEgressErrorAsync(
        () => harness.broker.send(egressRequest()),
        'ADDRESS_DENIED',
      );

      expect(harness.transport.requests).toHaveLength(0);
      expect(harness.resolver.hostnames).toEqual(['allowed.test']);
      expect(error.message).not.toContain('10.0.0.7');
      expect(error.message).not.toContain('127.0.0.1');
    },
  );
});

describe('T-038 allowlisted private and public IP literals', () => {
  it.each([
    'https://10.0.0.5',
    'https://169.254.169.254',
    'https://[fd00::1]',
    'https://[::1]',
  ])(
    'refuses allowlisted private IP literal %s with ADDRESS_DENIED',
    async (origin) => {
      const harness = createBrokerHarness({ allowlist: [origin] });

      await expectEgressErrorAsync(
        () =>
          harness.broker.send(
            egressRequest({ url: `${origin}/admin` }),
          ),
        'ADDRESS_DENIED',
      );

      expect(harness.resolver.hostnames).toHaveLength(0);
      expect(harness.transport.requests).toHaveLength(0);
    },
  );

  it('sends an allowlisted public IPv4 literal with the literal pinned', async () => {
    const harness = createBrokerHarness({
      allowlist: ['https://93.184.216.34'],
    });
    harness.transport.setHandler(() =>
      hopResponse({ status: 200, body: ['ok'] }),
    );

    const response = await harness.broker.send(
      egressRequest({ url: 'https://93.184.216.34/resource' }),
    );

    expect(response.status).toBe(200);
    expect(harness.resolver.hostnames).toHaveLength(0);
    expect(harness.transport.requests).toHaveLength(1);
    const sent = harness.transport.requests[0]!;
    expect(sent.pinnedAddress).toEqual({
      address: '93.184.216.34',
      family: 4,
    });
    expect(sent.url.hostname).toBe('93.184.216.34');
  });

  it('pins an allowlisted public IPv6 literal with brackets stripped', async () => {
    const ipv6 = '2606:2800:220:1:248:1893:25c8:1946';
    const harness = createBrokerHarness({
      allowlist: [`https://[${ipv6}]`],
    });
    harness.transport.setHandler(() =>
      hopResponse({ status: 200, body: ['ok'] }),
    );

    await harness.broker.send(
      egressRequest({ url: `https://[${ipv6}]/resource` }),
    );

    expect(harness.resolver.hostnames).toHaveLength(0);
    expect(harness.transport.requests).toHaveLength(1);
    const sent = harness.transport.requests[0]!;
    expect(sent.pinnedAddress).toEqual({ address: ipv6, family: 6 });
    expect(sent.url.hostname).toBe(`[${ipv6}]`);
  });
});
