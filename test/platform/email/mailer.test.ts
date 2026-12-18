import { describe, expect, it, vi } from 'vitest';
import { createMailer } from '../../../src/platform/email';
import type { MailConfig } from '../../../src/platform/email';

const TO = 'person@example.com';
const CODE = '123456';
const FROM = 'no-reply@example.com';
const API_KEY = 're_test_key';

const MESSAGE = { to: TO, code: CODE, expiresInMinutes: 10 };

interface ResendBody {
  from?: string;
  to?: string | string[];
  subject?: string;
  text?: string;
  html?: string;
  [key: string]: unknown;
}

function jsonResponse(status: number): Response {
  return new Response(JSON.stringify({ id: 'email_1' }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function sendWith(config: MailConfig): Promise<void> {
  const mailer = createMailer(config, {
    fetch: vi.fn() as unknown as typeof fetch,
    log: () => {},
  });
  await mailer.sendSignInCode(MESSAGE);
}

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
  it('posts the code to Resend with the API key and from address', async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(200),
    );
    const mailer = createMailer(
      { transport: 'resend', resendApiKey: API_KEY, from: FROM },
      { fetch: fetchMock as unknown as typeof fetch, log: () => {} },
    );

    await mailer.sendSignInCode(MESSAGE);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = fetchMock.mock.calls[0];
    expect(call).toBeDefined();
    const input = call?.[0];
    const init = call?.[1];
    expect(String(input)).toBe('https://api.resend.com/emails');
    expect(init?.method).toBe('POST');

    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${API_KEY}`);

    const body = JSON.parse(String(init?.body)) as ResendBody;
    expect(body.from).toBe(FROM);
    const recipients = Array.isArray(body.to) ? body.to : [body.to];
    expect(recipients).toContain(TO);
    expect(JSON.stringify(body)).toContain(CODE);
  });

  it('throws when Resend responds non-ok', async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(500),
    );
    const mailer = createMailer(
      { transport: 'resend', resendApiKey: API_KEY, from: FROM },
      { fetch: fetchMock as unknown as typeof fetch, log: () => {} },
    );

    await expect(mailer.sendSignInCode(MESSAGE)).rejects.toThrow();
  });

  it('rejects resend configuration without a key or from address', async () => {
    await expect(sendWith({ transport: 'resend', from: FROM })).rejects.toThrow();
    await expect(sendWith({ transport: 'resend', resendApiKey: API_KEY })).rejects.toThrow();
  });
});
