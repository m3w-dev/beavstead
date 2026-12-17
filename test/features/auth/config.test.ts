import { describe, expect, it } from 'vitest';
import {
  AuthConfigError,
  readAuthConfig,
} from '../../../src/features/auth/config';

const SECRET = 'test-secret';

/**
 * `readAuthConfig` only inspects auth variables; Next's ambient types
 * additionally require `NODE_ENV`, so every provided environment starts from
 * a test environment and layers overrides on top. (Mirrors `config.test.ts`.)
 */
function env(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { NODE_ENV: 'test', ...overrides };
}

function config(overrides: Record<string, string> = {}) {
  return readAuthConfig(env({ BETTER_AUTH_SECRET: SECRET, ...overrides }));
}

function authConfigError(fn: () => unknown): AuthConfigError {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(AuthConfigError);
  return caught as AuthConfigError;
}

describe('readAuthConfig secret', () => {
  it('requires BETTER_AUTH_SECRET when absent', () => {
    const error = authConfigError(() => readAuthConfig(env()));

    expect(error.variable).toBe('BETTER_AUTH_SECRET');
    expect(error.message).toContain('BETTER_AUTH_SECRET');
  });

  it('treats an empty BETTER_AUTH_SECRET as absent', () => {
    const error = authConfigError(() => readAuthConfig(env({ BETTER_AUTH_SECRET: '' })));

    expect(error.variable).toBe('BETTER_AUTH_SECRET');
  });

  it('returns the configured secret', () => {
    expect(config({ BETTER_AUTH_SECRET: 'another-secret' }).secret).toBe('another-secret');
  });
});

describe('readAuthConfig baseURL', () => {
  it('omits baseURL when BETTER_AUTH_URL is empty', () => {
    expect(config({ BETTER_AUTH_URL: '' }).baseURL).toBeUndefined();
  });

  it('returns an explicit BETTER_AUTH_URL', () => {
    expect(config({ BETTER_AUTH_URL: 'https://beavstead.example' }).baseURL).toBe(
      'https://beavstead.example',
    );
  });
});

describe('readAuthConfig cookieSecure', () => {
  it('honors AUTH_COOKIE_SECURE=true even for an http baseURL', () => {
    expect(
      config({ BETTER_AUTH_URL: 'http://localhost:8347', AUTH_COOKIE_SECURE: 'true' }).cookieSecure,
    ).toBe(true);
  });

  it('honors AUTH_COOKIE_SECURE=false even for an https baseURL', () => {
    expect(
      config({ BETTER_AUTH_URL: 'https://beavstead.example', AUTH_COOKIE_SECURE: 'false' })
        .cookieSecure,
    ).toBe(false);
  });

  it('rejects an invalid AUTH_COOKIE_SECURE', () => {
    const error = authConfigError(() => config({ AUTH_COOKIE_SECURE: 'yes' }));

    expect(error.variable).toBe('AUTH_COOKIE_SECURE');
    expect(error.message).toContain('AUTH_COOKIE_SECURE');
  });

  it('treats an empty AUTH_COOKIE_SECURE as absent and derives from an https baseURL', () => {
    expect(config({ BETTER_AUTH_URL: 'https://beavstead.example', AUTH_COOKIE_SECURE: '' }).cookieSecure).toBe(
      true,
    );
  });

  it('defaults to true for an https baseURL', () => {
    expect(config({ BETTER_AUTH_URL: 'https://beavstead.example' }).cookieSecure).toBe(true);
  });

  it('defaults to false for an http baseURL', () => {
    expect(config({ BETTER_AUTH_URL: 'http://localhost:8347' }).cookieSecure).toBe(false);
  });

  it('defaults to false when no baseURL is configured', () => {
    expect(config().cookieSecure).toBe(false);
  });
});

describe('readAuthConfig mail', () => {
  it('wraps a mail config failure into AuthConfigError naming the missing variable', () => {
    const error = authConfigError(() =>
      readAuthConfig(env({ BETTER_AUTH_SECRET: SECRET, EMAIL_TRANSPORT: 'resend' })),
    );

    expect(error).toBeInstanceOf(AuthConfigError);
    expect(error.variable).toBe('RESEND_API_KEY');
    expect(error.message).toContain('RESEND_API_KEY');
  });
});
