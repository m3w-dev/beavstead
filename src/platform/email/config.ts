/** Mail deliveries supported by the application. */

import 'server-only';

export type MailTransport = 'console' | 'resend';

/** Mail delivery settings resolved from the environment. */
export interface MailConfig {
  transport: MailTransport;
  resendApiKey?: string;
  from?: string;
}

/** Thrown when a mail environment variable is missing or invalid. */
export class MailConfigError extends Error {
  /** The environment variable that failed validation. */
  readonly variable: string;

  constructor(variable: string, detail?: string) {
    super(detail === undefined ? `Invalid or missing ${variable}` : `${detail} (${variable})`);
    this.name = 'MailConfigError';
    this.variable = variable;
  }
}

/** Environment lookups treat `undefined` and the empty string as absent. */
function readNonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === '' ? undefined : value;
}

function readTransport(env: NodeJS.ProcessEnv): MailTransport {
  const raw = readNonEmpty(env.EMAIL_TRANSPORT);
  if (raw === undefined) {
    return readNonEmpty(env.RESEND_API_KEY) === undefined ? 'console' : 'resend';
  }
  if (raw === 'console' || raw === 'resend') {
    return raw;
  }
  throw new MailConfigError(
    'EMAIL_TRANSPORT',
    `Unsupported EMAIL_TRANSPORT value ${JSON.stringify(raw)}; expected 'console' or 'resend'`,
  );
}

function requireNonEmpty(env: NodeJS.ProcessEnv, variable: string): string {
  const value = readNonEmpty(env[variable]);
  if (value === undefined) {
    throw new MailConfigError(variable, `Missing required ${variable}`);
  }
  return value;
}

/**
 * Read and validate mail configuration from an environment object.
 *
 * @throws {MailConfigError} When a required variable is absent or a variable
 * holds an unsupported value.
 */
export function readMailConfig(env: NodeJS.ProcessEnv): MailConfig {
  const transport = readTransport(env);

  return transport === 'resend'
    ? {
        transport,
        resendApiKey: requireNonEmpty(env, 'RESEND_API_KEY'),
        from: requireNonEmpty(env, 'EMAIL_FROM'),
      }
    : { transport };
}
