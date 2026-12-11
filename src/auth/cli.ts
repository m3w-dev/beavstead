/**
 * Operator CLI for household authentication setup.
 *
 * Run from the repository root with Node's built-in TypeScript support:
 *
 *   node src/auth/cli.ts invite <email> <role>
 *   node src/auth/cli.ts set-pin <pin>
 *
 * The explicit `.ts` extensions keep this entrypoint runnable directly, the
 * same way `src/platform/db/migrate.ts` is.
 */
import type postgres from 'postgres';
import { createClient, resolveDatabaseUrl } from '../platform/db/connection.ts';
import { ensureDeviceUser } from './device.ts';
import { createInvite, INVITE_ROLES } from './invites.ts';
import type { Role } from './invites.ts';
import { hashPin, isValidPin, PIN_LENGTH } from './pin.ts';

/** Origin used for invite links when `BETTER_AUTH_URL` is unset. */
const DEFAULT_BASE_URL = 'http://localhost:8347';

const USAGE = [
  'Usage:',
  '  node src/auth/cli.ts invite <email> <role>',
  '  node src/auth/cli.ts set-pin <pin>',
  '',
  `Roles: ${INVITE_ROLES.join(', ')}`,
  `PIN: exactly ${PIN_LENGTH} ASCII digits`,
].join('\n');

/** Raised when the arguments do not name a supported operation. */
class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

/** A validated CLI operation. */
type Command =
  | { readonly kind: 'invite'; readonly email: string; readonly role: Role }
  | { readonly kind: 'set-pin'; readonly pin: string };

function isRole(value: string): value is Role {
  return (INVITE_ROLES as readonly string[]).includes(value);
}

/**
 * Validate the raw arguments before any database work happens.
 *
 * Invalid or missing input must never reach `createInvite`/`ensureDeviceUser`,
 * so an operator typo cannot write a row.
 */
function parseArgs(argv: readonly string[]): Command {
  const [subcommand, ...rest] = argv;

  if (subcommand === undefined) {
    throw new UsageError('missing subcommand');
  }

  if (subcommand === 'invite') {
    const [email, role, ...extra] = rest;

    if (email === undefined || email.trim() === '') {
      throw new UsageError('invite requires an email and a role');
    }
    if (role === undefined) {
      throw new UsageError('invite requires a role');
    }
    if (extra.length > 0) {
      throw new UsageError(`unexpected arguments: ${extra.join(' ')}`);
    }
    if (!isRole(role)) {
      throw new UsageError(
        `invalid role ${JSON.stringify(role)}; expected one of: ${INVITE_ROLES.join(', ')}`,
      );
    }

    return { kind: 'invite', email, role };
  }

  if (subcommand === 'set-pin') {
    const [pin, ...extra] = rest;

    if (pin === undefined) {
      throw new UsageError('set-pin requires a PIN');
    }
    if (extra.length > 0) {
      throw new UsageError('unexpected arguments after the PIN');
    }
    if (!isValidPin(pin)) {
      throw new UsageError(`invalid PIN; expected exactly ${PIN_LENGTH} ASCII digits`);
    }

    return { kind: 'set-pin', pin };
  }

  throw new UsageError(`unknown subcommand ${JSON.stringify(subcommand)}`);
}

/** Public origin used to build invite links, without a trailing slash. */
function inviteBaseUrl(env: NodeJS.ProcessEnv): string {
  const configured = env.BETTER_AUTH_URL?.trim();
  const base = configured === undefined || configured === '' ? DEFAULT_BASE_URL : configured;
  return base.replace(/\/+$/, '');
}

async function runInvite(
  sql: postgres.Sql,
  command: Extract<Command, { kind: 'invite' }>,
): Promise<void> {
  const invite = await createInvite(sql, {
    email: command.email,
    role: command.role,
  });
  const link = `${inviteBaseUrl(process.env)}/invite?token=${invite.token}`;

  console.log(`[beavstead] invite created for ${invite.email} (${invite.role})`);
  console.log(`[beavstead] expires ${invite.expiresAt.toISOString()}`);
  // The service stores only the token hash; this is the sole plaintext copy.
  console.log(`[beavstead] invite link (shown once): ${link}`);
}

async function runSetPin(sql: postgres.Sql, pin: string): Promise<void> {
  // Validation happened in parseArgs; hashPin re-asserts the same contract.
  const pinHash = await hashPin(pin);
  const device = await ensureDeviceUser(sql);

  await sql.begin(async (trx) => {
    await trx`
      update households set pin_hash = ${pinHash} where id = ${device.householdId}
    `;

    // A changed PIN must invalidate any previously issued device sessions. The
    // update and delete commit together so a PIN change and revocation cannot
    // be observed half-applied.
    await trx`delete from sessions where user_id = ${device.id}`;
  });

  console.log(`[beavstead] household PIN updated for device user ${device.id}`);
}

async function main(): Promise<void> {
  let command: Command;

  try {
    command = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`[beavstead] ${error.message}`);
      console.error(USAGE);
      process.exitCode = 1;
      return;
    }
    throw error;
  }

  const databaseUrl = resolveDatabaseUrl(process.env);
  const sql = createClient(databaseUrl);

  try {
    if (command.kind === 'invite') {
      await runInvite(sql, command);
    } else {
      await runSetPin(sql, command.pin);
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((error: unknown) => {
  const detail = error instanceof Error ? error.message : String(error);
  console.error(`[beavstead] auth cli failed: ${detail}`);
  process.exitCode = 1;
});
