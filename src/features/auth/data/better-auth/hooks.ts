import { APIError } from 'better-auth';
import type { BetterAuthOptions } from 'better-auth';
import { createAuthMiddleware } from 'better-auth/api';
import type postgres from 'postgres';
import type { Mailer } from '../../../../platform/email';
import type { InviteService } from '../../application/invite-service';
import { shouldSendSignInCode } from '../../application/otp-policy';
import type { InviteStore } from '../../application/ports';
import { DEVICE_EMAIL } from '../../domain/identity';
import { normalizeEmail } from '../../domain/invite';
import { PIN_SESSION_TTL_SECONDS } from '../../domain/session';

/** Collaborators used to enforce invite-only user and session creation. */
export interface DatabaseHooksDependencies {
  /** Query used to resolve the household for a new session. */
  sql: postgres.Sql;
  /** Pending-invite lookups and invite acceptance. */
  invites: InviteService;
}

/**
 * Build the database hooks that keep sign-in invite-only and give every
 * session its household.
 *
 * A user is created only when a pending invite matches the address; the
 * invite supplies the household and role and is marked accepted afterwards.
 * A session is created only for a known user and inherits that user's
 * household.
 */
export function createDatabaseHooks({
  sql,
  invites,
}: DatabaseHooksDependencies): NonNullable<BetterAuthOptions['databaseHooks']> {
  return {
    user: {
      create: {
        async before(user) {
          const email =
            typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
          const invite = email === '' ? null : await invites.findPending(email);
          if (invite === null) {
            throw new APIError('BAD_REQUEST', {
              message: 'An invitation is required to sign in.',
            });
          }

          const name =
            typeof user.name === 'string' && user.name.trim() !== ''
              ? user.name
              : (email.split('@')[0] ?? email);

          return {
            data: {
              ...user,
              email,
              name,
              householdId: invite.householdId,
              role: invite.role,
              kind: 'person',
              emailVerified: true,
            },
          };
        },
        async after(user) {
          if (typeof user.email === 'string' && user.email !== '') {
            await invites.markAccepted(user.email);
          }
        },
      },
    },
    session: {
      create: {
        async before(session) {
          const userId =
            typeof session.userId === 'string' ? session.userId : '';
          if (userId === '') {
            throw new APIError('BAD_REQUEST', {
              message: 'Cannot create a session without a user.',
            });
          }

          const rows = await sql<{ household_id: string }[]>`
            select household_id from users where id = ${userId} limit 1
          `;
          const row = rows[0];
          if (row === undefined) {
            throw new APIError('BAD_REQUEST', {
              message: 'Cannot create a session for an unknown user.',
            });
          }

          return {
            data: {
              ...session,
              householdId: row.household_id,
            },
          };
        },
      },
    },
  };
}

/**
 * Build the request hooks that keep session cookies within their database
 * lifetime.
 *
 * Sessions are absolute, so refresh is disabled: personal sessions last seven
 * days and PIN device sessions last fifteen minutes. Re-issue only the device
 * session's browser cookie at the remaining database TTL so its Max-Age never
 * exceeds or silently outlives the stored session.
 */
export function createAfterHooks(): NonNullable<BetterAuthOptions['hooks']> {
  return {
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== '/get-session') {
        return;
      }

      const current = ctx.context.session;
      if (current?.session?.kind !== 'device') {
        return;
      }

      const remainingMs = current.session.expiresAt.getTime() - Date.now();
      if (remainingMs <= 0) {
        return;
      }

      const maxAge = Math.min(PIN_SESSION_TTL_SECONDS, Math.ceil(remainingMs / 1000));
      const sessionToken = ctx.context.authCookies.sessionToken;
      await ctx.setSignedCookie(
        sessionToken.name,
        current.session.token,
        ctx.context.secret,
        { ...sessionToken.attributes, maxAge },
      );
    }),
  };
}

/** Code delivered by `sendVerificationOTP`. */
export interface SendVerificationOtpInput {
  email: string;
  otp: string;
  type: string;
}

/** Collaborators used to decide whether and where a sign-in code is sent. */
export interface SendVerificationOtpDependencies {
  /** Pending-invite lookup. */
  invites: InviteService;
  /** Existing-user lookup used to admit returning members. */
  inviteStore: InviteStore;
  /** Transport that delivers the code. */
  mailer: Mailer;
}

/**
 * Build the email-OTP `sendVerificationOTP` handler.
 *
 * Invited addresses and returning members receive codes; the reserved device
 * address, blank addresses, and unknown addresses are silently ignored. The
 * `user.create.before` hook continues to enforce invites for genuinely new
 * users.
 */
export function createSendVerificationOtp({
  invites,
  inviteStore,
  mailer,
}: SendVerificationOtpDependencies): (
  input: SendVerificationOtpInput,
) => Promise<void> {
  return async ({ email, otp, type }) => {
    if (type !== 'sign-in') {
      return;
    }

    const normalized = normalizeEmail(email);
    if (normalized === '' || normalized === DEVICE_EMAIL) {
      return;
    }

    const invite = await invites.findPending(normalized);
    // Returning members have no pending invite but must still be able
    // to sign in; the user.create.before hook enforces invites for
    // genuinely new users.
    const userExists =
      invite === null
        ? (await inviteStore.findUserByEmail(normalized)) !== null
        : false;

    if (
      !shouldSendSignInCode({
        email: normalized,
        deviceEmail: DEVICE_EMAIL,
        hasPendingInvite: invite !== null,
        userExists,
      })
    ) {
      return;
    }

    await mailer.sendSignInCode({
      to: normalized,
      code: otp,
      expiresInMinutes: 10,
    });
  };
}
