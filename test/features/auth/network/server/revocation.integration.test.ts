import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AUTH_BASE_PATH,
  GET_SESSION_PATH,
  inviteAndSignIn,
  readJson,
  sessionCookie,
  sessionCredentials,
  signInWithServerCode,
  startAuthHarness,
} from '../../support';
import type { AuthHarness } from '../../support';

const enabled = process.env.BEAVSTEAD_TEST_PG === '1';

const SIGN_OUT_PATH = `${AUTH_BASE_PATH}/sign-out`;
const REVOKE_SESSION_PATH = `${AUTH_BASE_PATH}/revoke-session`;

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
    'T-B3-17 signs out server-side and clears the browser cookie',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const session = await inviteAndSignIn(scope, {
          email: 'sign-out@example.com',
          role: 'member',
        });

        const signOut = await scope.request(SIGN_OUT_PATH, {
          method: 'POST',
          headers: { cookie: session.cookie },
        });
        expect(signOut.status).toBe(200);

        const cleared = sessionCookie(signOut);
        expect(cleared.value).toBe('');
        expect(cleared.attributes.get('max-age')).toBe('0');

        const afterSignOut = await scope.request(GET_SESSION_PATH, {
          headers: { cookie: session.cookie },
        });
        expect(afterSignOut.status).toBe(200);
        await expect(readJson(afterSignOut)).resolves.toBeNull();

        const rows = await scope.sql<{ id: string }[]>`
          select id from sessions where token_hash = ${scope.tokenService.hash(session.token)}
        `;
        expect(rows).toHaveLength(0);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B3-18 revokes another session without disturbing the current one',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const first = await inviteAndSignIn(scope, {
          email: 'revoke@example.com',
          role: 'member',
        });

        const secondResponse = await signInWithServerCode(scope, first.email);
        expect(secondResponse.status).toBe(200);
        const second = sessionCredentials(secondResponse);
        expect(first.token).not.toBe(second.token);

        const revoke = await scope.request(REVOKE_SESSION_PATH, {
          method: 'POST',
          headers: { cookie: first.cookie },
          body: JSON.stringify({ token: second.token }),
        });
        expect(revoke.status).toBe(200);

        const revoked = await scope.request(GET_SESSION_PATH, {
          headers: { cookie: second.cookie },
        });
        expect(revoked.status).toBe(200);
        await expect(readJson(revoked)).resolves.toBeNull();

        const rows = await scope.sql<{ id: string }[]>`
          select id from sessions where token_hash = ${scope.tokenService.hash(second.token)}
        `;
        expect(rows).toHaveLength(0);

        const current = await scope.request(GET_SESSION_PATH, {
          headers: { cookie: first.cookie },
        });
        expect(current.status).toBe(200);
        const body = await readJson<{ user?: { email?: string } }>(current);
        expect(body?.user?.email).toBe(first.email);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );
});
