import 'server-only';

import { MailConfigError, readMailConfig } from '../../platform/email';
import type { MailConfig } from '../../platform/email';

/** Resolved authentication configuration derived from the environment. */
export interface AuthConfig {
  secret: string;
  baseURL?: string;
  cookieSecure: boolean;
  mail: MailConfig;
}

/** Thrown when an authentication environment variable is missing or invalid. */
export class AuthConfigError extends Error {
  /** The environment variable that failed validation. */
  readonly variable: string;

  constructor(variable: string, detail?: string) {
    const message =
      detail === undefined
        ? `Invalid or missing ${variable}`
        : detail.includes(variable)
          ? detail
          : `${detail} (${variable})`;
    super(message);
    this.name = 'AuthConfigError';
    this.variable = variable;
  }
}

function readNonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === '' ? undefined : value;
}

function readCookieSecure(env: NodeJS.ProcessEnv, baseURL: string | undefined): boolean {
  const raw = readNonEmpty(env.AUTH_COOKIE_SECURE);
  if (raw === undefined) {
    return baseURL?.startsWith('https://') ?? false;
  }
  if (raw === 'true') {
    return true;
  }
  if (raw === 'false') {
    return false;
  }
  throw new AuthConfigError(
    'AUTH_COOKIE_SECURE',
    `Unsupported AUTH_COOKIE_SECURE value ${JSON.stringify(raw)}; expected 'true' or 'false'`,
  );
}

function requireNonEmpty(env: NodeJS.ProcessEnv, variable: string): string {
  const value = readNonEmpty(env[variable]);
  if (value === undefined) {
    throw new AuthConfigError(variable, `Missing required ${variable}`);
  }
  return value;
}

/**
 * Read and validate authentication configuration from an environment object.
 *
 * @throws {AuthConfigError} When a required authentication variable is absent,
 * a variable holds an unsupported value, or `readMailConfig` rejects a mail
 * variable. A `MailConfigError` is caught and rethrown as an `AuthConfigError`.
 */
export function readAuthConfig(env: NodeJS.ProcessEnv): AuthConfig {
  const secret = requireNonEmpty(env, 'BETTER_AUTH_SECRET');
  const baseURL = readNonEmpty(env.BETTER_AUTH_URL);
  const cookieSecure = readCookieSecure(env, baseURL);

  let mail: MailConfig;
  try {
    mail = readMailConfig(env);
  } catch (error) {
    if (error instanceof MailConfigError) {
      throw new AuthConfigError(error.variable, error.message);
    }
    throw error;
  }

  return {
    secret,
    ...(baseURL === undefined ? {} : { baseURL }),
    cookieSecure,
    mail,
  };
}
