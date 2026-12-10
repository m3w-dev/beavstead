/** Mail delivery settings resolved from the environment. */
export interface AuthMailConfig {
  transport: 'console' | 'resend';
  resendApiKey?: string;
  from?: string;
}

/** Resolved authentication configuration derived from the environment. */
export interface AuthConfig {
  secret: string;
  baseURL?: string;
  cookieSecure: boolean;
  mail: AuthMailConfig;
}

/** Thrown when an authentication environment variable is missing or invalid. */
export class AuthConfigError extends Error {
  /** The environment variable that failed validation. */
  readonly variable: string;

  constructor(variable: string, detail?: string) {
    super(detail === undefined ? `Invalid or missing ${variable}` : `${detail} (${variable})`);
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

function readTransport(env: NodeJS.ProcessEnv): 'console' | 'resend' {
  const raw = readNonEmpty(env.EMAIL_TRANSPORT);
  if (raw === undefined) {
    return readNonEmpty(env.RESEND_API_KEY) === undefined ? 'console' : 'resend';
  }
  if (raw === 'console' || raw === 'resend') {
    return raw;
  }
  throw new AuthConfigError(
    'EMAIL_TRANSPORT',
    `Unsupported EMAIL_TRANSPORT value ${JSON.stringify(raw)}; expected 'console' or 'resend'`,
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
 * @throws {AuthConfigError} When a required variable is absent or a variable
 * holds an unsupported value.
 */
export function readAuthConfig(env: NodeJS.ProcessEnv): AuthConfig {
  const secret = requireNonEmpty(env, 'BETTER_AUTH_SECRET');
  const baseURL = readNonEmpty(env.BETTER_AUTH_URL);
  const cookieSecure = readCookieSecure(env, baseURL);
  const transport = readTransport(env);

  const mail: AuthMailConfig =
    transport === 'resend'
      ? {
          transport,
          resendApiKey: requireNonEmpty(env, 'RESEND_API_KEY'),
          from: requireNonEmpty(env, 'EMAIL_FROM'),
        }
      : { transport };

  return {
    secret,
    ...(baseURL === undefined ? {} : { baseURL }),
    cookieSecure,
    mail,
  };
}
