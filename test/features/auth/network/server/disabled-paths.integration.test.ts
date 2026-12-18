import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AUTH_BASE_PATH,
  inviteAndSignIn,
  startAuthHarness,
} from '../../support';
import type { AuthHarness } from '../../support';

const enabled = process.env.BEAVSTEAD_TEST_PG === '1';

let harness: AuthHarness | undefined;

function getHarness(): AuthHarness {
  if (harness === undefined) {
    throw new Error('auth harness was not started');
  }
  return harness;
}

describe.skipIf(!enabled)('auth HTTP surface (integration)', () => {
  beforeAll(async () => {
    harness = await startAuthHarness();
  }, 60_000);

  afterAll(async () => {
    await harness?.stop();
  }, 30_000);

  it(
    'T-B3-22 rejects sign-up, password sign-in, and password reset',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const disabled = [
          `${AUTH_BASE_PATH}/sign-up/email`,
          `${AUTH_BASE_PATH}/sign-in/email`,
          `${AUTH_BASE_PATH}/email-otp/request-password-reset`,
        ];

        for (const path of disabled) {
          const response = await scope.request(path, {
            method: 'POST',
            body: JSON.stringify({}),
          });
          expect([404, 405]).toContain(response.status);
        }
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B3-22b rejects list-sessions, revoke-other-sessions, and OTP checks',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const session = await inviteAndSignIn(scope, {
          email: 'disabled-session-endpoints@example.com',
          role: 'member',
        });

        const list = await scope.request(`${AUTH_BASE_PATH}/list-sessions`, {
          headers: { cookie: session.cookie },
        });
        expect.soft(list.status, 'list-sessions').toBe(404);

        const revokeOthers = await scope.request(
          `${AUTH_BASE_PATH}/revoke-other-sessions`,
          {
            method: 'POST',
            headers: { cookie: session.cookie },
            body: JSON.stringify({}),
          },
        );
        expect.soft(revokeOthers.status, 'revoke-other-sessions').toBe(404);

        const check = await scope.request(
          `${AUTH_BASE_PATH}/email-otp/check-verification-otp`,
          {
            method: 'POST',
            body: JSON.stringify({ email: session.email, otp: '000000' }),
          },
        );
        expect.soft(check.status, 'check-verification-otp').toBe(404);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );
});
