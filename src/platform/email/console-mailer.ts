import 'server-only';

import type { Mailer, MailerDependencies, SignInCodeMessage } from './mailer';

/**
 * Deliver sign-in codes to the server log.
 *
 * A self-hosted operator can read the code out of the server log when no
 * remote email transport is configured.
 */
export class ConsoleMailer implements Mailer {
  private readonly log: (message: string) => void;

  constructor(dependencies: MailerDependencies = {}) {
    this.log = dependencies.log ?? ((message: string) => console.log(message));
  }

  async sendSignInCode(message: SignInCodeMessage): Promise<void> {
    this.log(
      `[beavstead] sign-in code for ${message.to}: ${message.code} ` +
        `(expires in ${message.expiresInMinutes} minutes)`,
    );
  }
}
