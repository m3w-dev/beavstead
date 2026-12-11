import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVICE_EMAIL } from '../../../../src/features/auth/domain/identity';
import { InviteError } from '../../../../src/features/auth/domain/invite';
import type { Role } from '../../../../src/features/auth/domain/invite';
import { startAuthHarness } from '../support';
import type { AuthHarness, AuthScope } from '../support';

const enabled = process.env.BEAVSTEAD_TEST_PG === '1';

let harness: AuthHarness | undefined;

function getHarness(): AuthHarness {
  if (harness === undefined) {
    throw new Error('auth harness was not started');
  }
  return harness;
}

async function householdId(sql: AuthScope['sql']): Promise<string> {
  const rows = await sql<{ id: string }[]>`select id from households limit 1`;
  const row = rows[0];
  if (row === undefined) {
    throw new Error('the seeded household is missing');
  }
  return row.id;
}

describe.skipIf(!enabled)('invites and device user (integration)', () => {
  beforeAll(async () => {
    harness = await startAuthHarness();
  }, 60_000);

  afterAll(async () => {
    await harness?.stop();
  }, 30_000);

  it(
    'T-B3-19 stores only the hashed invite token',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const invite = await scope.invites.createInvite({
          email: 'invitee@example.com',
          role: 'member',
        });

        expect(invite.token.length).toBeGreaterThan(0);

        const rows = await scope.sql<{ token_hash: string }[]>`
          select token_hash from invites where id = ${invite.id}
        `;
        const row = rows[0];
        expect(row).toBeDefined();
        expect(row?.token_hash).toBe(scope.tokenService.hash(invite.token));
        expect(row?.token_hash).not.toBe(invite.token);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'finds a pending invite and returns null for expiry, acceptance, and unknown emails',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const household = await householdId(scope.sql);

        const pendingEmail = 'pending@example.com';
        const pending = await scope.invites.createInvite({
          email: pendingEmail,
          role: 'admin',
        });
        await expect(scope.invites.findPending(pendingEmail)).resolves.toEqual({
          id: pending.id,
          householdId: household,
          role: 'admin',
        });

        // Stored and looked up case-insensitively.
        const mixedEmail = 'MixedCase@Example.COM';
        const mixed = await scope.invites.createInvite({ email: mixedEmail, role: 'member' });
        await expect(
          scope.invites.findPending('mixedcase@example.com'),
        ).resolves.toMatchObject({ id: mixed.id, role: 'member' });

        await expect(scope.invites.findPending('nobody@example.com')).resolves.toBeNull();

        const expiredEmail = 'expired@example.com';
        const expired = await scope.invites.createInvite({
          email: expiredEmail,
          role: 'member',
        });
        await scope.sql`
          update invites set expires_at = now() - interval '1 minute' where id = ${expired.id}
        `;
        await expect(scope.invites.findPending(expiredEmail)).resolves.toBeNull();

        const acceptedEmail = 'accepted@example.com';
        await scope.invites.createInvite({ email: acceptedEmail, role: 'member' });
        await scope.invites.markAccepted(acceptedEmail);
        await expect(scope.invites.findPending(acceptedEmail)).resolves.toBeNull();
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'rotates the token on re-invite and leaves exactly one pending invite',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const email = 'rotate@example.com';
        const first = await scope.invites.createInvite({ email, role: 'member' });
        const second = await scope.invites.createInvite({ email, role: 'admin' });

        expect(second.token).not.toBe(first.token);

        const pending = await scope.sql<{ id: string; role: string; token_hash: string }[]>`
          select id, role, token_hash
          from invites
          where lower(email) = lower(${email}) and accepted_at is null
        `;
        expect(pending).toHaveLength(1);
        expect(pending[0]).toMatchObject({
          id: second.id,
          role: 'admin',
          token_hash: scope.tokenService.hash(second.token),
        });

        const oldToken = await scope.sql`
          select 1 from invites where token_hash = ${scope.tokenService.hash(first.token)}
        `;
        expect(oldToken).toHaveLength(0);

        await expect(scope.invites.findPending(email)).resolves.toMatchObject({
          id: second.id,
          role: 'admin',
        });
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'rejects an existing user, an invalid role, and the reserved device email',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const existingEmail = 'existing@example.com';
        await scope.sql`
          insert into users (household_id, email, display_name, role)
          values (${await householdId(scope.sql)}, ${existingEmail}, 'Existing', 'member')
        `;

        await expect(
          scope.invites.createInvite({ email: existingEmail, role: 'member' }),
        ).rejects.toBeInstanceOf(InviteError);

        await expect(
          scope.invites.createInvite({
            email: 'bad-role@example.com',
            role: 'owner' as unknown as Role,
          }),
        ).rejects.toBeInstanceOf(InviteError);

        await expect(
          scope.invites.createInvite({ email: DEVICE_EMAIL, role: 'limited' }),
        ).rejects.toBeInstanceOf(InviteError);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'rejects a malformed invite email before writing a row',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const before = await scope.sql<{ count: number }[]>`
          select count(*)::int as count from invites
        `;

        await expect(
          scope.invites.createInvite({ email: 'not-an-email', role: 'member' }),
        ).rejects.toBeInstanceOf(InviteError);

        const after = await scope.sql<{ count: number }[]>`
          select count(*)::int as count from invites
        `;
        expect(after[0]?.count).toBe(before[0]?.count);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'ensureDeviceUser fails closed when the reserved email belongs to a person',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const household = await householdId(scope.sql);
        await scope.sql`
          insert into users (household_id, email, display_name, role, kind)
          values (
            ${household},
            ${DEVICE_EMAIL},
            'Reserved impostor',
            'member',
            'person'
          )
        `;

        await expect(scope.devices.ensureDeviceUser(household)).rejects.toThrow(
          /occupied by a person/,
        );
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'ensureDeviceUser creates one limited device user and is idempotent',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const first = await scope.devices.ensureDeviceUser();
        expect(first.email).toBe(DEVICE_EMAIL);
        expect(first.role).toBe('limited');
        expect(first.kind).toBe('device');
        expect(typeof first.displayName).toBe('string');
        expect(first.displayName.length).toBeGreaterThan(0);

        const household = await householdId(scope.sql);
        const second = await scope.devices.ensureDeviceUser(household);
        expect(second.id).toBe(first.id);

        const rows = await scope.sql<
          {
            id: string;
            email: string;
            display_name: string;
            role: string;
            kind: string;
            email_verified: boolean;
          }[]
        >`
          select id, email, display_name, role, kind, email_verified
          from users
          where lower(email) = lower(${DEVICE_EMAIL})
        `;
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          id: first.id,
          email: DEVICE_EMAIL,
          display_name: first.displayName,
          role: 'limited',
          kind: 'device',
          email_verified: true,
        });
      } finally {
        await scope.close();
      }
    },
    30_000,
  );
});
