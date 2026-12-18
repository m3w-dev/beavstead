import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readJson, SEND_CODE_PATH, startAuthHarness } from '../../support';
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
    'T-B3-06b sends an OTP when Better Auth must infer the request origin',
    async () => {
      const scope = await getHarness().createScope({ baseURL: null });
      try {
        const email = 'inferred-origin@example.com';
        await scope.invites.createInvite({ email, role: 'member' });
        scope.mailer.reset();

        const response = await scope.request(SEND_CODE_PATH, {
          method: 'POST',
          body: JSON.stringify({ email, type: 'sign-in' }),
        });
        expect(response.status).toBe(200);

        const body = await readJson<{ success?: boolean }>(response);
        expect(body.success).toBe(true);
        expect(scope.mailer.messages).toHaveLength(1);
        expect(scope.mailer.messages[0]?.to).toBe(email);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );
});
