import { afterEach, describe, expect, it, vi } from 'vitest';
import { MailerError, createMailer } from '../../../src/platform/email';
import type {
  MailConfig,
  MailerEgress,
  MailerEgressRequest,
  MailerEgressResponse,
} from '../../../src/platform/email';

const TO = 'person@example.com';
const CODE = '123456';
const FROM = 'no-reply@example.com';
const API_KEY = 're_test_key';
const RESEND_URL = 'https://api.resend.com/emails';

const MESSAGE = { to: TO, code: CODE, expiresInMinutes: 10 };

interface ResendBody {
  from?: string;
  to?: string | string[];
  subject?: string;
  text?: string;
  html?: string;
  [key: string]: unknown;
}

const encoder = new TextEncoder();

function jsonResponse(
  status = 200,
  body = '{"id":"email_1"}',
  headers: Readonly<Record<string, string>> = {
    'content-type': 'application/json',
  },
): MailerEgressResponse {
  return { status, headers, body: encoder.encode(body) };
}

function createEgressStub(response: MailerEgressResponse = jsonResponse()): {
  egress: MailerEgress;
  requests: MailerEgressRequest[];
} {
  const requests: MailerEgressRequest[] = [];
  return {
    requests,
    egress: {
      async send(request) {
        requests.push(request);
        return response;
      },
    },
  };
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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createMailer console transport', () => {
  it('logs the recipient and code through the injected log', async () => {
    const lines: string[] = [];
    const mailer = createMailer(
      { transport: 'console' },
      { log: (message: string) => lines.push(message) },
    );

    await mailer.sendSignInCode(MESSAGE);

    expect(lines.some((line) => line.includes(TO) && line.includes(CODE))).toBe(true);
  });
});

describe('createMailer resend transport', () => {
  it('posts the code to Resend through the injected egress', async () => {
    const fetchSpy = stubFetchToThrow();
    const { egress, requests } = createEgressStub();
    const mailer = createMailer(
      { transport: 'resend', resendApiKey: API_KEY, from: FROM },
      { egress, log: () => {} },
    );

    await mailer.sendSignInCode(MESSAGE);

    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    expect(request.method).toBe('POST');
    expect(request.url).toBe(RESEND_URL);
    expect(request.headers.authorization).toBe(`Bearer ${API_KEY}`);
    expect(request.headers['content-type']).toBe('application/json');

    const body = JSON.parse(String(request.body)) as ResendBody;
    expect(body.from).toBe(FROM);
    const recipients = Array.isArray(body.to) ? body.to : [body.to];
    expect(recipients).toContain(TO);
    expect(body.subject).toBe('Your Beavstead sign-in code');
    expect(body.text).toContain(CODE);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects a non-ok response with its status and without leaking detail', async () => {
    const fetchSpy = stubFetchToThrow();
    const { egress } = createEgressStub(
      jsonResponse(500, 'detail-secret-value', {
        'content-type': 'application/json',
        'x-error-detail': 'header-secret-value',
      }),
    );
    const mailer = createMailer(
      { transport: 'resend', resendApiKey: API_KEY, from: FROM },
      { egress, log: () => {} },
    );

    const error = await captureMailerError(() => mailer.sendSignInCode(MESSAGE));

    expect(error.status).toBe(500);
    expect(error.message).toBe('Resend returned 500');
    expect(error.message).not.toContain('detail-secret-value');
    expect(error.message).not.toContain('header-secret-value');
    expect(error.message).not.toContain(API_KEY);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects a resend transport with no egress dependency before touching fetch', async () => {
    const fetchSpy = stubFetchToThrow();
    const mailer = createMailer(
      { transport: 'resend', resendApiKey: API_KEY, from: FROM },
      { log: () => {} },
    );

    const error = await captureMailerError(() => mailer.sendSignInCode(MESSAGE));

    expect(error.message).not.toContain(API_KEY);
    expect(error.message).not.toContain(CODE);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each<readonly [string, MailConfig, string]>([
    [
      'RESEND_API_KEY',
      { transport: 'resend', from: FROM },
      'RESEND_API_KEY is required for the Resend transport',
    ],
    [
      'EMAIL_FROM',
      { transport: 'resend', resendApiKey: API_KEY },
      'EMAIL_FROM is required for the Resend transport',
    ],
  ])('rejects resend configuration without %s', async (_variable, config, expected) => {
    const fetchSpy = stubFetchToThrow();
    const { egress, requests } = createEgressStub();
    const mailer = createMailer(config, { egress, log: () => {} });

    const error = await captureMailerError(() => mailer.sendSignInCode(MESSAGE));

    expect(error.message).toBe(expected);
    expect(requests).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
