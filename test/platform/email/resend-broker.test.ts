import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EgressError,
  createCoreAllowlistPolicy,
  createEgressBroker,
} from '../../../src/features/egress';
import type { EgressPrincipal } from '../../../src/features/egress';
import { MailerError, createMailer } from '../../../src/platform/email';
import type { Mailer, MailerEgress } from '../../../src/platform/email';
import {
  PUBLIC_ADDRESS,
  createFakeResolver,
  createFakeSecrets,
  createFakeTransport,
  createRecordingLogger,
  decode,
  headerValue,
  hopResponse,
} from '../../features/egress/support/broker-fakes';
import { expectEgressErrorAsync } from '../../features/egress/support/egress-error';

const TO = 'person@example.com';
const CODE = '654321';
const FROM = 'no-reply@example.com';
const API_KEY = 're_integration_secret_key';
const RESEND_URL = 'https://api.resend.com/emails';
const MESSAGE = { to: TO, code: CODE, expiresInMinutes: 10 };
const CORE_EMAIL: EgressPrincipal = { kind: 'core', name: 'email' };

function createFixture(): {
  mailer: Mailer;
  broker: ReturnType<typeof createEgressBroker>;
  transport: ReturnType<typeof createFakeTransport>;
  logger: ReturnType<typeof createRecordingLogger>;
} {
  const resolver = createFakeResolver([PUBLIC_ADDRESS]);
  const transport = createFakeTransport(() =>
    hopResponse({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: ['{"id":"email_1"}'],
    }),
  );
  const logger = createRecordingLogger();
  const broker = createEgressBroker({
    resolver,
    transport,
    allowlist: createCoreAllowlistPolicy(),
    secrets: createFakeSecrets(),
    logger,
  });
  const egress: MailerEgress = {
    async send(request) {
      return broker.send({ ...request, principal: CORE_EMAIL });
    },
  };
  const mailer = createMailer(
    { transport: 'resend', resendApiKey: API_KEY, from: FROM },
    { egress, log: () => {} },
  );
  return { mailer, broker, transport, logger };
}

function stubFetchToThrow() {
  const fetchSpy = vi.fn((): Promise<Response> => {
    throw new Error('direct fetch is forbidden');
  });
  vi.stubGlobal('fetch', fetchSpy);
  return fetchSpy;
}

async function captureMailerError(
  send: () => Promise<void>,
): Promise<MailerError> {
  let caught: unknown;
  try {
    await send();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(MailerError);
  return caught as MailerError;
}

function expectNoLeak(
  messages: readonly string[],
  forbidden: readonly string[],
): void {
  for (const message of messages) {
    for (const value of forbidden) {
      expect(message).not.toContain(value);
    }
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('T-021 resend mailer through egress broker', () => {
  it('sends the sign-in code through the broker without direct fetch or log leaks', async () => {
    const fetchSpy = stubFetchToThrow();
    const { mailer, transport, logger } = createFixture();

    await mailer.sendSignInCode(MESSAGE);

    expect(transport.requests).toHaveLength(1);
    const sent = transport.requests[0]!;
    expect(sent.url.href).toBe(RESEND_URL);
    expect(sent.method).toBe('POST');
    expect(headerValue(sent.headers, 'authorization')).toBe(`Bearer ${API_KEY}`);
    expect(headerValue(sent.headers, 'content-type')).toBe('application/json');
    const body = decode(sent.body!);
    expect(JSON.parse(body)).toMatchObject({ from: FROM, to: TO });
    expect(body).toContain(CODE);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(logger.messages().length).toBeGreaterThan(0);
    expectNoLeak(logger.messages(), [API_KEY, CODE]);
  });

  it('allows the Resend origin for the core email principal', async () => {
    const fetchSpy = stubFetchToThrow();
    const { broker, transport } = createFixture();

    const response = await broker.send({
      principal: CORE_EMAIL,
      method: 'GET',
      url: RESEND_URL,
    });

    expect(response.status).toBe(200);
    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]?.url.href).toBe(RESEND_URL);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses a non-allowlisted host for the core email principal', async () => {
    const fetchSpy = stubFetchToThrow();
    const { broker, transport } = createFixture();

    const error = await expectEgressErrorAsync(
      () =>
        broker.send({
          principal: CORE_EMAIL,
          method: 'GET',
          url: 'https://other.example/',
        }),
      'HOST_NOT_ALLOWED',
    );

    expect(error).toBeInstanceOf(EgressError);
    expect(transport.requests).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses secret references for the core email principal', async () => {
    const fetchSpy = stubFetchToThrow();
    const { broker, transport } = createFixture();

    await expectEgressErrorAsync(
      () =>
        broker.send({
          principal: CORE_EMAIL,
          method: 'POST',
          url: RESEND_URL,
          headers: { authorization: 'Bearer {{secret:resend_api_key}}' },
          body: '{}',
        }),
      'SECRET_UNAVAILABLE',
    );

    expect(transport.requests).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('maps a non-ok broker response to MailerError without leaking detail', async () => {
    const fetchSpy = stubFetchToThrow();
    const { mailer, transport, logger } = createFixture();
    transport.setHandler(() =>
      hopResponse({
        status: 503,
        headers: {
          'content-type': 'application/json',
          'x-remote-error': 'remote-header-detail',
        },
        body: ['remote-secret-detail'],
      }),
    );

    const error = await captureMailerError(() => mailer.sendSignInCode(MESSAGE));

    expect(error.status).toBe(503);
    expect(error.message).toBe('Resend returned 503');
    expect(error.message).not.toContain('remote-secret-detail');
    expect(error.message).not.toContain('remote-header-detail');
    expect(error.message).not.toContain(API_KEY);
    expect(logger.messages().length).toBeGreaterThan(0);
    expectNoLeak(logger.messages(), [
      API_KEY,
      CODE,
      'remote-secret-detail',
      'remote-header-detail',
    ]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('maps a broker transport failure to a static MailerError', async () => {
    const fetchSpy = stubFetchToThrow();
    const { mailer, transport, logger } = createFixture();
    transport.setHandler(() => {
      throw new Error(`upstream failed Bearer ${API_KEY} code ${CODE}`);
    });

    const error = await captureMailerError(() => mailer.sendSignInCode(MESSAGE));

    expect(error.message).toBe('Failed to reach the Resend API');
    expect(error.cause).toBeUndefined();
    expect(error.status).toBeUndefined();
    expect(error.message).not.toContain(API_KEY);
    expect(error.message).not.toContain(CODE);
    expect(error.message).not.toContain('upstream failed');
    expect(logger.messages().length).toBeGreaterThan(0);
    expectNoLeak(logger.messages(), [API_KEY, CODE, 'upstream failed']);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
