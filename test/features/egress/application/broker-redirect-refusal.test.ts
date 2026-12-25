import { describe, expect, it } from 'vitest';
import { hopResponse } from '../support/broker-fakes';
import { createBrokerHarness, egressRequest } from '../support/broker-harness';
import { expectEgressErrorAsync } from '../support/egress-error';

describe('T-018 same-origin redirect refusal', () => {
  it.each([
    ['cross-host even if separately allowlisted', 'https://other.test/next'],
    ['cross-port', 'https://allowed.test:8443/next'],
    ['scheme downgrade', 'http://allowed.test/next'],
    ['protocol-relative cross-host', '//evil.test/next'],
    ['javascript scheme', 'javascript:alert(1)'],
  ] as const)(
    'refuses %s with REDIRECT_NOT_ALLOWED without sending to the new target',
    async (_label, location) => {
      const harness = createBrokerHarness({
        allowlist: ['https://allowed.test', 'https://other.test'],
      });
      harness.transport.setHandler(() =>
        hopResponse({ status: 302, headers: { location } }),
      );

      const error = await expectEgressErrorAsync(
        () =>
          harness.broker.send(
            egressRequest({ url: 'https://allowed.test/start' }),
          ),
        'REDIRECT_NOT_ALLOWED',
      );

      expect(harness.transport.requests).toHaveLength(1);
      expect(harness.transport.requests[0]?.url.href).toBe(
        'https://allowed.test/start',
      );
      expect(harness.resolver.hostnames).toEqual(['allowed.test']);
      expect(error.message).not.toContain('other.test');
      expect(error.message).not.toContain('evil.test');
      expect(error.message).not.toContain('javascript');
      expect(error.message).not.toContain('allowed.test:8443');
    },
  );

  it('propagates SECRET_REF_OUTSIDE_HEADERS for a secret marker in Location', async () => {
    const harness = createBrokerHarness();
    harness.transport.setHandler(() =>
      hopResponse({
        status: 302,
        headers: {
          location: 'https://allowed.test/next?token={{secret:api_key}}',
        },
      }),
    );

    await expectEgressErrorAsync(
      () =>
        harness.broker.send(
          egressRequest({ url: 'https://allowed.test/start' }),
        ),
      'SECRET_REF_OUTSIDE_HEADERS',
    );

    expect(harness.transport.requests).toHaveLength(1);
    expect(harness.secrets.calls).toHaveLength(0);
  });
});
