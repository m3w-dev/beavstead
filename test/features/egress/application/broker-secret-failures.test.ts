import { describe, expect, it } from 'vitest';
import type { EgressRequest } from '../../../../src/features/egress/application/ports';
import { bytes } from '../support/broker-fakes';
import { createBrokerHarness, egressRequest } from '../support/broker-harness';
import { expectEgressErrorAsync } from '../support/egress-error';

describe('T-013 broker secret reference failures', () => {
  it('rejects an unavailable secret with SECRET_UNAVAILABLE', async () => {
    const knownSecret = 'sk-known-secret-value';
    const harness = createBrokerHarness({
      secrets: { known: knownSecret },
    });

    const error = await expectEgressErrorAsync(
      () =>
        harness.broker.send(
          egressRequest({
            headers: {
              Authorization: 'Bearer {{secret:known}}',
              'X-Missing': '{{secret:missing}}',
            },
          }),
        ),
      'SECRET_UNAVAILABLE',
    );

    expect(harness.transport.requests).toHaveLength(0);
    expect(error.message).not.toContain(knownSecret);
    expect(error.message).not.toContain('Bearer');
  });

  it('rejects a malformed reference with SECRET_REF_INVALID', async () => {
    const harness = createBrokerHarness({
      secrets: { api_key: 'sk-live-valid' },
    });

    await expectEgressErrorAsync(
      () =>
        harness.broker.send(
          egressRequest({
            headers: { Authorization: 'Bearer {{secret:}}' },
          }),
        ),
      'SECRET_REF_INVALID',
    );

    expect(harness.transport.requests).toHaveLength(0);
  });

  it('rejects a leftover secret marker with SECRET_REF_RESIDUE without leaking it', async () => {
    const secretValue = 'sk-{{secret:inner}}-suffix';
    const harness = createBrokerHarness({
      secrets: { api_key: secretValue },
    });

    const error = await expectEgressErrorAsync(
      () =>
        harness.broker.send(
          egressRequest({
            headers: { Authorization: 'Bearer {{secret:api_key}}' },
          }),
        ),
      'SECRET_REF_RESIDUE',
    );

    expect(harness.transport.requests).toHaveLength(0);
    expect(error.message).not.toContain('sk-');
    expect(error.message).not.toContain('inner');
  });

  it('rejects CRLF in a resolved secret with INVALID_HEADER_VALUE without leaking it', async () => {
    const secretValue = 'sk-live\r\nX-Injected: evil';
    const harness = createBrokerHarness({
      secrets: { api_key: secretValue },
    });

    const error = await expectEgressErrorAsync(
      () =>
        harness.broker.send(
          egressRequest({
            headers: { Authorization: 'Bearer {{secret:api_key}}' },
          }),
        ),
      'INVALID_HEADER_VALUE',
    );

    expect(harness.transport.requests).toHaveLength(0);
    expect(error.message).not.toContain('sk-live');
    expect(error.message).not.toContain('X-Injected');
  });

  it.each<readonly [string, Partial<EgressRequest>]>([
    ['URL path', { url: 'https://allowed.test/{{secret:api_key}}' }],
    [
      'URL query',
      { url: 'https://allowed.test/search?q={{secret:api_key}}' },
    ],
    [
      'string body',
      {
        method: 'POST',
        url: 'https://allowed.test/api',
        body: '{"token":"{{secret:api_key}}"}',
      },
    ],
    [
      'byte body with mixed case',
      {
        method: 'POST',
        url: 'https://allowed.test/api',
        body: bytes('prefix {{SeCrEt:api_key}} suffix'),
      },
    ],
  ])(
    'refuses a secret marker in %s with SECRET_REF_OUTSIDE_HEADERS',
    async (_label, overrides) => {
      const secretValue = 'sk-live-must-not-leak';
      const harness = createBrokerHarness({
        secrets: { api_key: secretValue },
      });

      const error = await expectEgressErrorAsync(
        () => harness.broker.send(egressRequest(overrides)),
        'SECRET_REF_OUTSIDE_HEADERS',
      );

      expect(harness.transport.requests).toHaveLength(0);
      expect(error.message).not.toContain(secretValue);
      expect(error.message).not.toContain('{{secret');
      expect(error.message).not.toContain('token');
    },
  );
});
