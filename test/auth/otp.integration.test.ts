import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createInvite, markInviteAccepted } from '../../src/auth/invites';
import { hashToken } from '../../src/auth/tokens';
import {
  AUTH_BASE_PATH,
  expireLatestVerification,
  inviteAndSignIn,
  latestVerification,
  readJson,
  sessionCookieHeader,
  signInToken,
  startAuthHarness,
  TEST_SECRET,
} from './test-support';
import type { AuthHarness, AuthScope, CapturingMailer } from './test-support';

const enabled = process.env.BEAVSTEAD_TEST_PG === '1';

const SEND_CODE_PATH = `${AUTH_BASE_PATH}/email-otp/send-verification-otp`;
const SIGN_IN_PATH = `${AUTH_BASE_PATH}/sign-in/email-otp`;
const GET_SESSION_PATH = `${AUTH_BASE_PATH}/get-session`;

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

async function inviteHouseholdId(sql: AuthScope['sql'], inviteId: string): Promise<string> {
  const rows = await sql<{ household_id: string }[]>`
    select household_id from invites where id = ${inviteId}
  `;
  const row = rows[0];
  if (row === undefined) {
    throw new Error(`invite ${inviteId} does not exist`);
  }
  return row.household_id;
}

interface ServerOnlyAuthApi {
  createVerificationOTP(input: {
    body: { email: string; type: 'sign-in' };
  }): Promise<string>;
}

/** Create a sign-in OTP without going through the mailer (server-only setup). */
async function createVerificationOTP(scope: AuthScope, email: string): Promise<string> {
  const api = scope.auth.api as unknown as ServerOnlyAuthApi;
  return api.createVerificationOTP({ body: { email, type: 'sign-in' } });
}

describe.skipIf(!enabled)('email OTP and session flow (integration)', () => {
  beforeAll(async () => {
    harness = await startAuthHarness();
  }, 60_000);

  afterAll(async () => {
    await harness?.stop();
  }, 30_000);

  it(
    'T-B3-06 sends one six-digit code to an invited email without creating a user',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const email = 'invited@example.com';
        await createInvite(scope.sql, { email, role: 'member' });
        scope.mailer.reset();

        const response = await sendCode(scope, email);
        expect(response.status).toBe(200);

        const body = await readJson<{ success?: boolean }>(response);
        expect(body.success).toBe(true);

        expect(scope.mailer.messages).toHaveLength(1);
        const message = scope.mailer.messages[0];
        expect(message).toBeDefined();
        expect(message?.to).toBe(email);
        expect(message?.code).toMatch(/^\d{6}$/);
        expect(message?.expiresInMinutes).toBeGreaterThan(0);

        await expect(userRows(scope.sql, email)).resolves.toHaveLength(0);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B3-07 silently ignores an uninvited email and rejects a server-created OTP',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const email = 'stranger@example.com';
        scope.mailer.reset();

        const response = await sendCode(scope, email);
        expect(response.status).toBe(200);
        const body = await readJson<{ success?: boolean }>(response);
        expect(body.success).toBe(true);

        expect(scope.mailer.messages).toHaveLength(0);
        await expect(userRows(scope.sql, email)).resolves.toHaveLength(0);

        // A code minted outside the invite flow must not grant access.
        const otp = await createVerificationOTP(scope, email);
        expect(otp).toMatch(/^\d{6}$/);

        const signIn = await postSignIn(scope, email, otp);
        expect(signIn.status).not.toBe(200);
        await expect(userRows(scope.sql, email)).resolves.toHaveLength(0);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B3-07 sends no code for expired or already-accepted invites',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const expiredEmail = 'expired@example.com';
        const expired = await createInvite(scope.sql, { email: expiredEmail, role: 'member' });
        await scope.sql`
          update invites set expires_at = now() - interval '1 minute' where id = ${expired.id}
        `;

        scope.mailer.reset();
        const expiredResponse = await sendCode(scope, expiredEmail);
        expect(expiredResponse.status).toBe(200);
        expect(scope.mailer.messages).toHaveLength(0);

        const acceptedEmail = 'accepted@example.com';
        await createInvite(scope.sql, { email: acceptedEmail, role: 'member' });
        await markInviteAccepted(scope.sql, acceptedEmail);

        scope.mailer.reset();
        const acceptedResponse = await sendCode(scope, acceptedEmail);
        expect(acceptedResponse.status).toBe(200);
        expect(scope.mailer.messages).toHaveLength(0);

        await expect(userRows(scope.sql, expiredEmail)).resolves.toHaveLength(0);
        await expect(userRows(scope.sql, acceptedEmail)).resolves.toHaveLength(0);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B3-08 signs in with the captured code and creates the invited user',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const email = 'member@example.com';
        const invite = await createInvite(scope.sql, { email, role: 'member' });
        const household = await inviteHouseholdId(scope.sql, invite.id);

        scope.mailer.reset();
        await sendCode(scope, email);
        const code = codeFor(scope.mailer, email);

        const response = await postSignIn(scope, email, code);
        expect(response.status).toBe(200);

        const body = await readJson<{
          token?: unknown;
          user?: { email?: string; role?: string };
        }>(response);
        expect(typeof body.token).toBe('string');
        expect(body.user?.email).toBe(email);
        expect(body.user?.role).toBe('member');

        const cookies = response.headers.getSetCookie();
        expect(cookies.join('\n')).toContain('session_token');

        const users = await userRows(scope.sql, email);
        expect(users).toHaveLength(1);
        expect(users[0]?.household_id).toBe(household);
        expect(users[0]?.role).toBe('member');

        const invites = await scope.sql<{ accepted_at: Date | null }[]>`
          select accepted_at from invites where id = ${invite.id}
        `;
        expect(invites[0]?.accepted_at).not.toBeNull();
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B3-06c sends a fresh code to a returning member and signs them in again',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const first = await inviteAndSignIn(scope, {
          email: 'returning@example.com',
          role: 'member',
        });
        expect(first.response.status).toBe(200);

        const before = scope.mailer.messages.length;

        const requested = await sendCode(scope, first.email);
        expect(requested.status).toBe(200);
        expect(scope.mailer.messages.length).toBe(before + 1);

        const code = codeFor(scope.mailer, first.email);
        expect(code).toMatch(/^\d{6}$/);

        const second = await postSignIn(scope, first.email, code);
        expect(second.status).toBe(200);
        await expect(sessionCount(scope.sql)).resolves.toBe(2);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B3-03 stores only the session token hash while the cookie resolves the session',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const email = 'session@example.com';
        await createInvite(scope.sql, { email, role: 'member' });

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
        expect(sessions[0]?.token_hash).toBe(hashToken(token));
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

  it(
    'T-B3-05 stores a non-code verification value under an identifier without the email',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const email = 'verification@example.com';
        await createInvite(scope.sql, { email, role: 'member' });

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
        expect(storedHash).not.toBe(hashToken(code));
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
        await createInvite(scope.sql, { email, role: 'member' });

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
        await createInvite(scope.sql, { email, role: 'member' });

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
        await createInvite(scope.sql, { email, role: 'member' });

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

  it(
    'T-B3-20 captures the recipient and code without touching the network',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const email = 'capture@example.com';
        await createInvite(scope.sql, { email, role: 'member' });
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
