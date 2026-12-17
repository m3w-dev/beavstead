import 'server-only';

import type { MailConfig } from './config';
import { ConsoleMailer } from './console-mailer';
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

  return new ResendMailer(
    {
      ...(config.resendApiKey === undefined ? {} : { resendApiKey: config.resendApiKey }),
      ...(config.from === undefined ? {} : { from: config.from }),
    },
    dependencies,
  );
}
