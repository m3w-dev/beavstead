import { describe, expect, it } from 'vitest';
import { createEgressBroker } from '../../../../src/features/egress/application/broker';
import { EgressError } from '../../../../src/features/egress/domain/errors';
import { runWithTrace } from '../../../../src/platform/observability/trace';
import {
  PUBLIC_ADDRESS,
  createFakeAllowlist,
  createFakeResolver,
  createFakeSecrets,
  createFakeTransport,
  createRecordingLogger,
  hopResponse,
} from '../support/broker-fakes';
import { egressRequest } from '../support/broker-harness';

describe('T-014 redacted egress logging', () => {
  it('logs one redacted info line on success', async () => {
    const sink = createRecordingLogger();
    const transport = createFakeTransport(() =>
      hopResponse({
        status: 201,
        headers: { 'x-secret-echo': 'response-secret-value' },
        body: ['success-body-secret'],
      }),
    );
    const resolver = createFakeResolver([PUBLIC_ADDRESS]);
    const allowlist = createFakeAllowlist(['https://allowed.test']);
    const secrets = createFakeSecrets({
      api_key: 'sk-log-secret-value',
      unused: 'unused-secret-value',
    });

    const response = await runWithTrace(
      async (context) => {
        const broker = createEgressBroker({
          resolver,
          transport,
          allowlist,
          secrets,
          logger: context.logger,
        });
        return broker.send(
          egressRequest({
            method: 'POST',
            url: 'https://allowed.test/search?token=query-secret-value#fragment-secret',
            headers: {
              Authorization: 'Bearer {{secret:api_key}}',
              Cookie: 'session=cookie-secret-value',
            },
            body: 'body-secret-value',
          }),
        );
      },
      { sink },
    );

    expect(response.status).toBe(201);
    expect(sink.infos()).toHaveLength(1);
    expect(sink.warns()).toHaveLength(0);
    expect(sink.errors()).toHaveLength(0);

    const message = sink.infos()[0]!;
    for (const token of [
      'egress request',
      'method=POST',
      'origin=https://allowed.test',
      'path=/search',
      'status=201',
    ]) {
      expect(message).toContain(token);
    }
    expect(message).toMatch(/durationMs=\d+(?:\.\d+)?/);
    expect(message).not.toContain('?');
    expect(message).not.toContain('#');

    for (const value of [
      'query-secret-value',
      'fragment-secret',
      'sk-log-secret-value',
      'unused-secret-value',
      'cookie-secret-value',
      'body-secret-value',
      'response-secret-value',
      'success-body-secret',
      'Bearer',
      'session=',
    ]) {
      expect(message).not.toContain(value);
    }
  });

  it('logs one redacted warn line and a safe error on transport failure', async () => {
    const sink = createRecordingLogger();
    const secretValue = 'sk-log-secret-value';
    const transport = createFakeTransport(() => {
      throw new Error(
        `raw transport failure Authorization: Bearer ${secretValue}?token=query-secret-value`,
      );
    });
    const resolver = createFakeResolver([PUBLIC_ADDRESS]);
    const allowlist = createFakeAllowlist(['https://allowed.test']);
    const secrets = createFakeSecrets({ api_key: secretValue });

    const caught = await runWithTrace(
      async (context) => {
        const broker = createEgressBroker({
          resolver,
          transport,
          allowlist,
          secrets,
          logger: context.logger,
        });
        try {
          await broker.send(
            egressRequest({
              method: 'PUT',
              url: 'https://allowed.test/resource?token=query-secret-value',
              headers: {
                Authorization: 'Bearer {{secret:api_key}}',
                'X-Custom': 'header-secret-value',
              },
              body: 'body-secret-value',
            }),
          );
          return null;
        } catch (error) {
          return error;
        }
      },
      { sink },
    );

    if (!(caught instanceof EgressError)) {
      throw new Error('expected broker to throw EgressError');
    }
    expect(caught.code).toBe('TRANSPORT_ERROR');
    expect(caught.cause).toBeUndefined();

    expect(sink.warns()).toHaveLength(1);
    expect(sink.infos()).toHaveLength(0);
    expect(sink.errors()).toHaveLength(0);

    const message = sink.warns()[0]!;
    expect(message).toContain('egress request failed');
    expect(message).toContain('code=TRANSPORT_ERROR');
    expect(message).toMatch(/durationMs=\d+(?:\.\d+)?/);

    for (const value of [
      'raw transport failure',
      secretValue,
      'query-secret-value',
      'header-secret-value',
      'body-secret-value',
      'Authorization',
      'X-Custom',
      'Bearer',
    ]) {
      expect(message).not.toContain(value);
      expect(caught.message).not.toContain(value);
    }
    expect(caught.message).not.toContain('raw transport failure');
  });
});
