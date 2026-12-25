import 'server-only';

import { MailerError } from './mailer';
import type {
  Mailer,
  MailerDependencies,
  MailerEgressResponse,
  SignInCodeMessage,
} from './mailer';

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

function assertOk(response: MailerEgressResponse): void {
  if (response.status < 200 || response.status > 299) {
    throw new MailerError(`Resend returned ${response.status}`, {
      status: response.status,
    });
  }
}

/**
 * Deliver sign-in codes through the Resend API.
 *
 * The code is sent to Resend via the egress broker and never written to the
 * server log.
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

    const { egress } = this.dependencies;
    if (egress === undefined) {
      throw new MailerError('Egress broker is required for the Resend transport');
    }

    let response: MailerEgressResponse;
    try {
      response = await egress.send({
        method: 'POST',
        url: RESEND_ENDPOINT,
        headers: {
          authorization: `Bearer ${resendApiKey}`,
          'content-type': 'application/json',
        },
        body: resendBody(from, message),
      });
    } catch {
      throw new MailerError('Failed to reach the Resend API');
    }

    assertOk(response);
  }
}
