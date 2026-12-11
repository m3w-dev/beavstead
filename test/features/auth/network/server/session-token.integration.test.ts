import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AUTH_BASE_PATH,
  GET_SESSION_PATH,
  readJson,
  sessionCookieHeader,
  signInToken,
  startAuthHarness,
} from '../../support';
import type { AuthHarness, AuthScope, CapturingMailer } from '../../support';

const enabled = process.env.BEAVSTEAD_TEST_PG === '1';

const SEND_CODE_PATH = `${AUTH_BASE_PATH}/email-otp/send-verification-otp`;
const SIGN_IN_PATH = `${AUTH_BASE_PATH}/sign-in/email-otp`;

let harness: AuthHarness | undefined;

function getHarness(): AuthHarness {
  if (harness === undefined) {
    throw new Error('auth harness was not started');
  }
  return harness;
}

function codeFor(mailer: CapturingMailer, email: string): string {
  const code = mailer.lastCode(email);
  if (code === undefined) {
    throw new Error(`no sign-in code was sent to ${email}`);
  }
  return code;
}

async function sendCode(scope: AuthScope, email: string): Promise<Response> {
  return scope.request(SEND_CODE_PATH, {
    method: 'POST',
    body: JSON.stringify({ email, type: 'sign-in' }),
  });
}

async function postSignIn(scope: AuthScope, email: string, otp: string): Promise<Response> {
  return scope.request(SIGN_IN_PATH, {
    method: 'POST',
    body: JSON.stringify({ email, otp }),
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
    'T-B3-03 stores only the session token hash while the cookie resolves the session',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const email = 'session@example.com';
        await scope.invites.createInvite({ email, role: 'member' });

        scope.mailer.reset();
        await sendCode(scope, email);
        const code = codeFor(scope.mailer, email);

        const response = await postSignIn(scope, email, code);
        expect(response.status).toBe(200);

        const token = await signInToken(response);
        const cookie = sessionCookieHeader(response);

        const sessions = await scope.sql<{ token_hash: string }[]>`
          select token_hash from sessions
        `;
        expect(sessions).toHaveLength(1);
        expect(sessions[0]?.token_hash).toBe(scope.tokenService.hash(token));
        expect(sessions[0]?.token_hash).not.toBe(token);

        const sessionResponse = await scope.request(GET_SESSION_PATH, {
          headers: { cookie },
        });
        expect(sessionResponse.status).toBe(200);
        const sessionBody = await readJson<{ user?: { email?: string } } | null>(
          sessionResponse,
        );
        expect(sessionBody?.user?.email).toBe(email);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );
});
