import { describe, expect, it } from 'vitest';
import { MailConfigError, readMailConfig } from '../../../src/platform/email/config';

/**
 * `readMailConfig` only inspects mail variables; Next's ambient types
 * additionally require `NODE_ENV`, so every provided environment starts from
 * a test environment and layers overrides on top.
 */
function env(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { NODE_ENV: 'test', ...overrides };
}

function config(overrides: Record<string, string> = {}) {
  return readMailConfig(env(overrides));
}

function mailConfigError(fn: () => unknown): MailConfigError {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(MailConfigError);
  return caught as MailConfigError;
}

describe('readMailConfig transport selection', () => {
  it('accepts the console transport without a key or from address', () => {
    const mail = config({ EMAIL_TRANSPORT: 'console' });

    expect(mail.transport).toBe('console');
    expect(mail.resendApiKey).toBeUndefined();
    expect(mail.from).toBeUndefined();
  });

  it('accepts the resend transport when the key and from address are present', () => {
    const mail = config({
      EMAIL_TRANSPORT: 'resend',
      RESEND_API_KEY: 're_123',
      EMAIL_FROM: 'no-reply@example.com',
    });

    expect(mail.transport).toBe('resend');
    expect(mail.resendApiKey).toBe('re_123');
    expect(mail.from).toBe('no-reply@example.com');
  });

  it('rejects an invalid EMAIL_TRANSPORT', () => {
    const error = mailConfigError(() => config({ EMAIL_TRANSPORT: 'smtp' }));

    expect(error.variable).toBe('EMAIL_TRANSPORT');
    expect(error.message).toContain('EMAIL_TRANSPORT');
  });

  it('selects resend when the transport is unset and a key is present', () => {
    expect(
      config({ RESEND_API_KEY: 're_123', EMAIL_FROM: 'no-reply@example.com' }).transport,
    ).toBe('resend');
  });

  it('selects console when the transport is unset and no key is present', () => {
    expect(config().transport).toBe('console');
  });

  it('treats an empty transport as unset', () => {
    expect(
      config({ EMAIL_TRANSPORT: '', RESEND_API_KEY: 're_123', EMAIL_FROM: 'no-reply@example.com' })
        .transport,
    ).toBe('resend');
    expect(config({ EMAIL_TRANSPORT: '' }).transport).toBe('console');
  });

  it('treats an empty RESEND_API_KEY as absent when choosing the default transport', () => {
    expect(config({ RESEND_API_KEY: '' }).transport).toBe('console');
  });
});

describe('readMailConfig resend requirements', () => {
  it('requires RESEND_API_KEY for the resend transport', () => {
    const error = mailConfigError(() =>
      config({ EMAIL_TRANSPORT: 'resend', EMAIL_FROM: 'no-reply@example.com' }),
    );

    expect(error.variable).toBe('RESEND_API_KEY');
    expect(error.message).toContain('RESEND_API_KEY');
  });

  it('requires EMAIL_FROM for the resend transport', () => {
    const error = mailConfigError(() =>
      config({ EMAIL_TRANSPORT: 'resend', RESEND_API_KEY: 're_123' }),
    );

    expect(error.variable).toBe('EMAIL_FROM');
    expect(error.message).toContain('EMAIL_FROM');
  });
});
