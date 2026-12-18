import 'server-only';

import type { Auth } from 'better-auth';
import type { SessionClaims, SessionReader } from '../../application/ports.ts';

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * Read session claims from Better Auth.
 *
 * Missing or malformed fields become empty strings so the domain actor
 * resolver can fail closed instead of trusting a partial session.
 */
export function createBetterAuthSessionReader(auth: Auth): SessionReader {
  return {
    async read(cookieHeader: string | null): Promise<SessionClaims | null> {
      if (cookieHeader === null || cookieHeader === '') {
        return null;
      }

      const result = await auth.api.getSession({
        headers: new Headers({ cookie: cookieHeader }),
      });
      if (result === null) {
        return null;
      }

      const record = result as unknown as {
        session?: Record<string, unknown>;
        user?: Record<string, unknown>;
      };
      const session = record.session ?? {};
      const user = record.user ?? {};

      return {
        sessionId: asString(session.id),
        householdId: asString(session.householdId),
        sessionKind: asString(session.kind),
        userId: asString(user.id),
        userHouseholdId: asString(user.householdId),
        role: asString(user.role),
        userKind: asString(user.kind),
      };
    },
  };
}
