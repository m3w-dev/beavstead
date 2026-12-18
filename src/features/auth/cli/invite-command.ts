import 'server-only';

import type { DatabaseClient } from '../../../platform/db/connection.ts';
import { createInviteService } from '../application/invite-service.ts';
import { nodeTokenService } from '../data/crypto/token-service.ts';
import { createInviteStore } from '../data/postgres/invite-store.ts';
import type { Role } from '../domain/identity.ts';

/** Origin used for invite links when `BETTER_AUTH_URL` is unset. */
const DEFAULT_BASE_URL = 'http://localhost:8347';

/** Input accepted by {@link runInviteCommand}. */
export interface InviteCommandInput {
  email: string;
  role: Role;
}

/** Public origin used to build invite links, without a trailing slash. */
function inviteBaseUrl(env: NodeJS.ProcessEnv): string {
  const configured = env.BETTER_AUTH_URL?.trim();
  const base = configured === undefined || configured === '' ? DEFAULT_BASE_URL : configured;
  return base.replace(/\/+$/, '');
}

/** Create and print an invite. */
export async function runInviteCommand(
  sql: DatabaseClient,
  input: InviteCommandInput,
): Promise<void> {
  const invites = createInviteService({
    store: createInviteStore(sql),
    tokens: nodeTokenService,
  });

  const invite = await invites.createInvite({
    email: input.email,
    role: input.role,
  });
  const link = `${inviteBaseUrl(process.env)}/invite?token=${invite.token}`;

  console.log(`[beavstead] invite created for ${invite.email} (${invite.role})`);
  console.log(`[beavstead] expires ${invite.expiresAt.toISOString()}`);
  // The service stores only the token hash; this is the sole plaintext copy.
  console.log(`[beavstead] invite link (shown once): ${link}`);
}
