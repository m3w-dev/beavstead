import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AUTH_BASE_PATH,
  expireLatestVerification,
  latestVerification,
  startAuthHarness,
  TEST_SECRET,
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

async function userRows(
  sql: AuthScope['sql'],
  email: string,
): Promise<{ id: string; household_id: string; role: string }[]> {
  return sql<{ id: string; household_id: string; role: string }[]>`
    select id, household_id, role from users where lower(email) = lower(${email})
  `;
}

async function sessionCount(sql: AuthScope['sql']): Promise<number> {
  const rows = await sql<{ count: number }[]>`select count(*)::int as count from sessions`;
  return rows[0]?.count ?? -1;
}

describe.skipIf(!enabled)('email OTP and session flow (integration)', () => {
  beforeAll(async () => {
    harness = await startAuthHarness();
  }, 60_000);

  afterAll(async () => {
    await harness?.stop();
  }, 30_000);

  it(
    'T-B3-05 stores a non-code verification value under an identifier without the email',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const email = 'verification@example.com';
        await scope.invites.createInvite({ email, role: 'member' });

        scope.mailer.reset();
        await sendCode(scope, email);
        const code = codeFor(scope.mailer, email);

        const verification = await latestVerification(scope.sql);
        const expectedHash = createHmac('sha256', TEST_SECRET).update(code).digest('hex');
        const separator = verification.value.lastIndexOf(':');
        const storedHash =
          separator === -1 ? verification.value : verification.value.slice(0, separator);

        expect(verification.value).not.toBe(code);
        expect(verification.value).not.toMatch(/^\d{6}$/);
        expect(storedHash).not.toBe(scope.tokenService.hash(code));
        expect(storedHash).toBe(expectedHash);
        expect(verification.value.startsWith(expectedHash)).toBe(true);
        expect(verification.identifier.toLowerCase()).not.toContain(email.toLowerCase());
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B3-09 rejects an expired verification and creates no session',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const email = 'expired-code@example.com';
        await scope.invites.createInvite({ email, role: 'member' });

        scope.mailer.reset();
        await sendCode(scope, email);
        const code = codeFor(scope.mailer, email);

        await expireLatestVerification(scope.sql);

        const response = await postSignIn(scope, email, code);
        expect(response.status).not.toBe(200);
        await expect(sessionCount(scope.sql)).resolves.toBe(0);
        await expect(userRows(scope.sql, email)).resolves.toHaveLength(0);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B3-10 locks after wrong guesses and accepts a freshly requested code',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const email = 'locked@example.com';
        await scope.invites.createInvite({ email, role: 'member' });

        scope.mailer.reset();
        await sendCode(scope, email);
        const code = codeFor(scope.mailer, email);
        const wrong = code === '000000' ? '111111' : '000000';

        for (let attempt = 0; attempt < 5; attempt += 1) {
          const response = await postSignIn(scope, email, wrong);
          expect(response.status).not.toBe(200);
        }

        const locked = await postSignIn(scope, email, code);
        expect(locked.status).not.toBe(200);

        const before = scope.mailer.messages.length;
        const requested = await sendCode(scope, email);
        expect(requested.status).toBe(200);
        expect(scope.mailer.messages.length).toBe(before + 1);

        const fresh = codeFor(scope.mailer, email);
        const accepted = await postSignIn(scope, email, fresh);
        expect(accepted.status).toBe(200);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B3-11 rejects a replayed code without creating a second session',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const email = 'replay@example.com';
        await scope.invites.createInvite({ email, role: 'member' });

        scope.mailer.reset();
        await sendCode(scope, email);
        const code = codeFor(scope.mailer, email);

        const first = await postSignIn(scope, email, code);
        expect(first.status).toBe(200);
        await expect(sessionCount(scope.sql)).resolves.toBe(1);

        const replay = await postSignIn(scope, email, code);
        expect(replay.status).not.toBe(200);
        await expect(sessionCount(scope.sql)).resolves.toBe(1);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );
});
