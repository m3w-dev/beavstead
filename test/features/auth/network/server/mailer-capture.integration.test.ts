import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AUTH_BASE_PATH, startAuthHarness } from '../../support';
import type { AuthHarness, AuthScope } from '../../support';

const enabled = process.env.BEAVSTEAD_TEST_PG === '1';

const SEND_CODE_PATH = `${AUTH_BASE_PATH}/email-otp/send-verification-otp`;

let harness: AuthHarness | undefined;

function getHarness(): AuthHarness {
  if (harness === undefined) {
    throw new Error('auth harness was not started');
  }
  return harness;
}

async function sendCode(scope: AuthScope, email: string): Promise<Response> {
  return scope.request(SEND_CODE_PATH, {
    method: 'POST',
    body: JSON.stringify({ email, type: 'sign-in' }),
  });
}

describe.skipIf(!enabled)('email OTP and session flow (integration)', () => {
  beforeAll(async () => {
    harness = await startAuthHarness();
  }, 60_000);

  afterAll(async () => {
    await harness?.stop();
  }, 30_000);

  it(
    'T-B3-20 captures the recipient and code without touching the network',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const email = 'capture@example.com';
        await scope.invites.createInvite({ email, role: 'member' });
        scope.mailer.reset();

        const fetchSpy = vi.fn();
        vi.stubGlobal('fetch', fetchSpy);
        try {
          const response = await sendCode(scope, email);
          expect(response.status).toBe(200);
          expect(fetchSpy).not.toHaveBeenCalled();
        } finally {
          vi.unstubAllGlobals();
        }

        expect(scope.mailer.messages).toHaveLength(1);
        const message = scope.mailer.messages[0];
        expect(message).toBeDefined();
        expect(message?.to).toBe(email);
        expect(message?.code).toMatch(/^\d{6}$/);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );
});
