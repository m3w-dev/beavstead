import type { AuthBundle } from '../../index';

/** Resolves the process-wide auth bundle. */
export type GetAuth = () => Promise<AuthBundle>;

/**
 * Build a request handler that delegates to the lazily created Better Auth
 * instance.
 *
 * The route stays thin: resolving configuration, opening the database client,
 * and closing it are owned by the auth bundle in the composition root.
 */
export function createAuthHandler(
  getAuth: GetAuth,
): (request: Request) => Promise<Response> {
  return async (request) => (await getAuth()).auth.handler(request);
}
