import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  GET_SESSION_PATH,
  inviteAndSignIn,
  latestSession,
  parseSetCookies,
  sessionCookie,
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
    'T-B3-12 sets a host-scoped, HTTP-only 7-day personal session cookie',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const session = await inviteAndSignIn(scope, {
          email: 'cookie@example.com',
          role: 'member',
        });
        const cookie = sessionCookie(session.response);

        expect(cookie.name).toContain('session_token');
        expect(cookie.attributes.has('httponly')).toBe(true);
        expect(cookie.attributes.get('path')).toBe('/');
        expect(String(cookie.attributes.get('samesite')).toLowerCase()).toBe('lax');
        expect(cookie.attributes.has('domain')).toBe(false);
        expect(cookie.attributes.has('secure')).toBe(false);
        expect(cookie.attributes.get('max-age')).toBe('604800');
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B3-12b leaves a personal session untouched by the device after-hook',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const session = await inviteAndSignIn(scope, {
          email: 'personal-refresh@example.com',
          role: 'member',
        });

        const before = await latestSession(scope.sql);
        const beforeExpiry = before.expires_at.getTime();

        const response = await scope.request(GET_SESSION_PATH, {
          headers: { cookie: session.cookie },
        });
        expect(response.status).toBe(200);

        const after = await latestSession(scope.sql);
        expect(after.expires_at.getTime()).toBe(beforeExpiry);

        const reissued = parseSetCookies(response).filter((cookie) =>
          cookie.name.includes('session_token'),
        );
        expect(reissued).toHaveLength(0);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );
});
