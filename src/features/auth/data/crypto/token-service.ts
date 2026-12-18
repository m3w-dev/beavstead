import 'server-only';

import { createHash, randomBytes } from 'node:crypto';
import type { TokenService } from '../../application/ports.ts';

/**
 * Hash a session token with SHA-256 and return the lowercase hex digest.
 *
 * Tokens are stored only as their hash so a database leak does not expose
 * usable bearer credentials.
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * Generate a cryptographically random, URL-safe token.
 *
 * @param bytes - Number of random bytes to encode. Defaults to 32 (256 bits).
 */
export function generateToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** Node-backed {@link TokenService}. */
export const nodeTokenService: TokenService = {
  generate: generateToken,
  hash: hashToken,
};
