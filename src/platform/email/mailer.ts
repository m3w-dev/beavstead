/** A one-time sign-in code to deliver to a recipient. */

import 'server-only';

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
