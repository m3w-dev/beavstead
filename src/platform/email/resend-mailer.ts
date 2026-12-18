import 'server-only';

import { MailerError } from './mailer';
import type { Mailer, MailerDependencies, SignInCodeMessage } from './mailer';

/** Resolved settings required by the Resend transport. */
export interface ResendMailerConfig {
  readonly resendApiKey?: string;
  readonly from?: string;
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
 * Deliver sign-in codes through the Resend API.
 *
 * The code is sent to Resend and never written to the server log.
 */
export class ResendMailer implements Mailer {
  private readonly config: ResendMailerConfig;
  private readonly dependencies: MailerDependencies;

  constructor(config: ResendMailerConfig, dependencies: MailerDependencies = {}) {
    this.config = config;
    this.dependencies = dependencies;
  }

  async sendSignInCode(message: SignInCodeMessage): Promise<void> {
    const { resendApiKey, from } = this.config;
    if (resendApiKey === undefined || resendApiKey === '') {
      throw new MailerError('RESEND_API_KEY is required for the Resend transport');
    }
    if (from === undefined || from === '') {
      throw new MailerError('EMAIL_FROM is required for the Resend transport');
    }

    const fetchImpl = this.dependencies.fetch ?? fetch;

    let response: Response;
    try {
      response = await fetchImpl(RESEND_ENDPOINT, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${resendApiKey}`,
          'content-type': 'application/json',
        },
        body: resendBody(from, message),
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
  }
}
