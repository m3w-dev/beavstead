import type { MailConfig } from './config';
import { ConsoleMailer } from './console-mailer';
import { MailerError } from './mailer';
import type { Mailer, MailerDependencies } from './mailer';
import { ResendMailer } from './resend-mailer';

/**
 * Create a mailer for the given configuration.
 *
 * The console transport logs the recipient and code so a self-hosted operator
 * can read the code out of the server log. The Resend transport POSTs the
 * message to the Resend API and never logs the code.
 */
export function createMailer(
  config: MailConfig,
  dependencies: MailerDependencies = {},
): Mailer {
  if (config.transport === 'console') {
    return new ConsoleMailer(dependencies);
  }

  if (config.resendApiKey === undefined || config.resendApiKey === '') {
    throw new MailerError('RESEND_API_KEY is required for the Resend transport');
  }
  if (config.from === undefined || config.from === '') {
    throw new MailerError('EMAIL_FROM is required for the Resend transport');
  }

  return new ResendMailer(
    { resendApiKey: config.resendApiKey, from: config.from },
    dependencies,
  );
}
