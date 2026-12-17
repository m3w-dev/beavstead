/**
 * Operator CLI for household authentication setup.
 *
 * Run from the repository root with Node's built-in TypeScript support:
 *
 *   node src/features/auth/cli/main.ts invite <email> <role>
 *   node src/features/auth/cli/main.ts set-pin <pin>
 *
 * The explicit `.ts` extensions keep this entrypoint runnable directly, the
 * same way `src/platform/db/migrate.ts` is.
 */

import 'server-only';

import { createClient, resolveDatabaseUrl } from '../../../platform/db/connection.ts';
import { INVITE_ROLES, isRole } from '../domain/invite.ts';
import type { Role } from '../domain/identity.ts';
import { isValidPin, PIN_LENGTH } from '../domain/pin.ts';
import { runInviteCommand } from './invite-command.ts';
import { runSetPinCommand } from './set-pin-command.ts';

const USAGE = [
  'Usage:',
  '  node src/features/auth/cli/main.ts invite <email> <role>',
  '  node src/features/auth/cli/main.ts set-pin <pin>',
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

/**
 * Validate the raw arguments before any database work happens.
 *
 * Invalid or missing input must never reach the invite or device use cases,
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
      await runInviteCommand(sql, command);
    } else {
      await runSetPinCommand(sql, command.pin);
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
