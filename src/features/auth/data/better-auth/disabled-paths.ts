/** Paths that are not part of this application's invitation-only auth flow. */

import 'server-only';

export const DISABLED_PATHS: readonly string[] = [
  '/sign-up/email',
  '/sign-in/email',
  '/sign-in/social',
  '/reset-password',
  '/request-password-reset',
  '/forget-password',
  '/send-verification-email',
  '/verify-email',
  '/change-email',
  '/change-password',
  '/set-password',
  '/delete-user',
  '/email-otp/request-password-reset',
  '/email-otp/reset-password',
  '/forget-password/email-otp',
  '/email-otp/verify-email',
  '/email-otp/change-email',
  '/email-otp/request-email-change',
  '/email-otp/check-verification-otp',
  '/list-sessions',
  '/revoke-other-sessions',
];
