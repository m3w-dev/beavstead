import type { Mailer } from '../../../../src/platform/email';

/** A sign-in code captured by {@link CapturingMailer}. */
export interface CapturedMessage {
  to: string;
  code: string;
  expiresInMinutes: number;
}

/**
 * In-memory mailer that records every code instead of sending anything.
 *
 * Tests use this as both the production `Mailer` implementation handed to
 * `createAuth` and the observable record of what was sent.
 */
export class CapturingMailer implements Mailer {
  readonly messages: CapturedMessage[] = [];

  async sendSignInCode(message: CapturedMessage): Promise<void> {
    this.messages.push({ ...message });
  }

  /** The most recent code sent to `email`, or `undefined` when none was. */
  lastCode(email: string): string | undefined {
    const needle = email.toLowerCase();
    for (let index = this.messages.length - 1; index >= 0; index -= 1) {
      const message = this.messages[index];
      if (message !== undefined && message.to.toLowerCase() === needle) {
        return message.code;
      }
    }
    return undefined;
  }

  /** Forget captured messages so a test can assert on a fresh window. */
  reset(): void {
    this.messages.length = 0;
  }
}
