import { describe, expect, it } from 'vitest';
import { EgressError } from '../../../../src/features/egress/domain/errors';
import type { EgressPrincipal } from '../../../../src/features/egress/application/ports';
import {
  bytes,
  decode,
  headerNames,
  headerValue,
  hopResponse,
} from '../support/broker-fakes';
import {
  DEFAULT_PRINCIPAL,
  createBrokerHarness,
  egressRequest,
} from '../support/broker-harness';
import { expectEgressErrorAsync } from '../support/egress-error';

describe('T-010 egress broker allowlist enforcement', () => {
  it('sends to an allowlisted host through the transport', async () => {
    const harness = createBrokerHarness();
    harness.transport.setHandler(() =>
      hopResponse({
        status: 200,
        headers: { 'content-type': 'text/plain' },
        body: ['hello'],
      }),
    );

    const response = await harness.broker.send(
      egressRequest({ url: 'https://allowed.test/path?x=1' }),
    );

    expect(response.status).toBe(200);
    expect(decode(response.body)).toBe('hello');
    expect(harness.allowlist.principals).toEqual([DEFAULT_PRINCIPAL]);
    expect(harness.transport.requests).toHaveLength(1);
    expect(harness.transport.requests[0]?.url.href).toBe(
      'https://allowed.test/path?x=1',
    );
  });

  it('refuses a host absent from the allowlist with HOST_NOT_ALLOWED', async () => {
    const harness = createBrokerHarness({
      allowlist: ['https://allowed.test'],
    });

    await expectEgressErrorAsync(
      () => harness.broker.send(egressRequest({ url: 'https://other.test/path' })),
      'HOST_NOT_ALLOWED',
    );

    expect(harness.transport.requests).toHaveLength(0);
    expect(harness.resolver.hostnames).toHaveLength(0);
  });

  it('propagates an EgressError raised by the allowlist policy', async () => {
    const harness = createBrokerHarness();
    const policyError = new EgressError(
      'INVALID_ALLOWLIST_ENTRY',
      'Allowlist entry must be a canonical https origin.',
    );
    harness.allowlist.setHandler(() => {
      throw policyError;
    });

    const error = await expectEgressErrorAsync(
      () => harness.broker.send(egressRequest()),
      'INVALID_ALLOWLIST_ENTRY',
    );

    expect(error).toBe(policyError);
    expect(harness.transport.requests).toHaveLength(0);
  });
});

describe('T-012 broker header secret interpolation', () => {
  it('resolves referenced secrets with the principal and renders them for the transport', async () => {
    const principal: EgressPrincipal = {
      kind: 'mod',
      householdId: 'household-9',
      modId: 'mod-42',
    };
    const apiKey = 'sk-live-secret-123';
    const tenant = 'acme-tenant-secret';
    const harness = createBrokerHarness({
      secrets: {
        api_key: apiKey,
        tenant,
        unused: 'must-not-be-resolved-value',
      },
    });
    harness.transport.setHandler(() =>
      hopResponse({ status: 200, body: ['ok'] }),
    );

    const response = await harness.broker.send(
      egressRequest({
        principal,
        method: 'POST',
        url: 'https://allowed.test/api',
        headers: {
          Authorization: 'Bearer {{secret:api_key}}',
          'X-Tenant': '{{secret:tenant}}:{{secret:api_key}}',
          'X-Plain': 'no-secret-here',
        },
        body: 'request-body-value',
      }),
    );

    const sent = harness.transport.requests[0];
    expect(sent).toBeDefined();
    expect(headerValue(sent!.headers, 'Authorization')).toBe(`Bearer ${apiKey}`);
    expect(headerValue(sent!.headers, 'X-Tenant')).toBe(`${tenant}:${apiKey}`);
    expect(headerValue(sent!.headers, 'X-Plain')).toBe('no-secret-here');
    expect(sent!.body).toEqual(bytes('request-body-value'));

    expect(harness.secrets.calls.length).toBeGreaterThan(0);
    for (const call of harness.secrets.calls) {
      expect(call.principal).toEqual(principal);
    }
    expect(
      [...new Set(harness.secrets.calls.map((call) => call.name))].sort(),
    ).toEqual(['api_key', 'tenant']);

    expect(decode(response.body)).not.toContain(apiKey);
    expect(decode(response.body)).not.toContain(tenant);
    for (const message of harness.logger.messages()) {
      expect(message).not.toContain(apiKey);
      expect(message).not.toContain(tenant);
      expect(message).not.toContain('Bearer');
    }
  });
});

describe('T-039 forbidden caller headers', () => {
  it.each([
    ['Host', 'evil.test'],
    ['HOST', 'allowed.test'],
    ['host', 'evil.test'],
    ['Content-Length', '100'],
    ['content-length', '0'],
    ['Transfer-Encoding', 'chunked'],
    ['TRANSFER-ENCODING', 'identity'],
    ['Connection', 'keep-alive'],
    ['connection', 'close'],
  ] as const)(
    'refuses caller header %s with FORBIDDEN_HEADER before transport',
    async (name, value) => {
      const harness = createBrokerHarness();

      await expectEgressErrorAsync(
        () =>
          harness.broker.send(
            egressRequest({
              headers: { [name]: value, 'X-Allowed': 'kept' },
            }),
          ),
        'FORBIDDEN_HEADER',
      );

      expect(harness.transport.requests).toHaveLength(0);
    },
  );

  it('does not add Host or connection-level headers to transport requests', async () => {
    const harness = createBrokerHarness();
    harness.transport.setHandler(() =>
      hopResponse({ status: 200, body: ['ok'] }),
    );

    await harness.broker.send(
      egressRequest({ headers: { 'X-Custom': 'kept' } }),
    );

    const sent = harness.transport.requests[0];
    expect(sent).toBeDefined();
    expect(headerNames(sent!.headers)).not.toContain('Host');
    expect(headerValue(sent!.headers, 'host')).toBeUndefined();
    expect(headerValue(sent!.headers, 'connection')).toBeUndefined();
    expect(headerValue(sent!.headers, 'content-length')).toBeUndefined();
    expect(headerValue(sent!.headers, 'transfer-encoding')).toBeUndefined();
    expect(headerValue(sent!.headers, 'X-Custom')).toBe('kept');
  });
});
