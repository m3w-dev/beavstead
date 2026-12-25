import 'server-only';

export { createMailer } from './create-mailer';
export { MailConfigError, readMailConfig } from './config';
export type { MailConfig, MailTransport } from './config';
export { MailerError } from './mailer';
export type {
  Mailer,
  MailerDependencies,
  MailerEgress,
  MailerEgressRequest,
  MailerEgressResponse,
  SignInCodeMessage,
} from './mailer';
