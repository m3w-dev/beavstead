import type { AuthMailConfig } from './config';

/** A one-time sign-in code to deliver to a recipient. */
export interface SignInCodeMessage {
  /** Recipient address. */
  readonly to: string;
  /** The six-digit sign-in code. */
  readonly code: string;
  /** How long the code remains valid, in minutes. */
  readonly expiresInMinutes: number;
}

/** Delivers sign-in codes through the configured transport. */
export interface Mailer {
  /** Send a sign-in code to the recipient. */
  sendSignInCode(message: SignInCodeMessage): Promise<void>;
}

/** Thrown when a mail transport is misconfigured or delivery fails. */
export class MailerError extends Error {
  /** HTTP status reported by the remote transport, when one is known. */
  readonly status: number | undefined;

  constructor(message: string, options: { status?: number; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'MailerError';
    this.status = options.status;
  }
}

/** Injectable seams for the mail transports. */
export interface MailerDependencies {
  fetch?: typeof fetch;
  log?: (message: string) => void;
}

const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const SUBJECT = 'Your Beavstead sign-in code';

function resendBody(from: string, message: SignInCodeMessage): string {
  return JSON.stringify({
    from,
    to: message.to,
    subject: SUBJECT,
    text:
      `Your Beavstead sign-in code is ${message.code}. ` +
      `It expires in ${message.expiresInMinutes} minutes.`,
  });
}

/**
 * Create a mailer for the given configuration.
 *
 * The console transport logs the recipient and code so a self-hosted operator
 * can read the code out of the server log. The Resend transport POSTs the
 * message to the Resend API and never logs the code.
 */
export function createMailer(
  config: AuthMailConfig,
  dependencies: MailerDependencies = {},
): Mailer {
  const log = dependencies.log ?? ((message: string) => console.log(message));

  return {
    async sendSignInCode(message: SignInCodeMessage): Promise<void> {
      if (config.transport === 'console') {
        log(
          `[beavstead] sign-in code for ${message.to}: ${message.code} ` +
            `(expires in ${message.expiresInMinutes} minutes)`,
        );
        return;
      }

      if (config.resendApiKey === undefined || config.resendApiKey === '') {
        throw new MailerError('RESEND_API_KEY is required for the Resend transport');
      }
      if (config.from === undefined || config.from === '') {
        throw new MailerError('EMAIL_FROM is required for the Resend transport');
      }

      const fetchImpl = dependencies.fetch ?? fetch;

      let response: Response;
      try {
        response = await fetchImpl(RESEND_ENDPOINT, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${config.resendApiKey}`,
            'content-type': 'application/json',
          },
          body: resendBody(config.from, message),
          signal: AbortSignal.timeout(10_000),
        });
      } catch (error) {
        throw new MailerError('Failed to reach the Resend API', { cause: error });
      }

      if (!response.ok) {
        let detail = '';
        try {
          detail = (await response.text()).trim();
        } catch {
          detail = '';
        }
        throw new MailerError(
          `Resend returned ${response.status}${detail === '' ? '' : `: ${detail}`}`,
          { status: response.status },
        );
      }
    },
  };
}
