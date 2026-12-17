/** Input accepted by {@link buildTrustedOrigins}. */

import 'server-only';

export interface TrustedOriginOptions {
  /** Public origin Better Auth trusts, when configured. */
  baseURL?: string;
}

/**
 * Resolve the origins Better Auth should trust for a request.
 *
 * A configured `baseURL` is the allowlist and short-circuits the request: no
 * request-derived origin is ever added. Without one, the request's own origin
 * is used so a deployment can infer its host, with the `Host` header supplying
 * the same-origin variant. A caller-supplied `Origin` header is never trusted.
 *
 * Unparseable URLs contribute no origin instead of throwing.
 */
export function buildTrustedOrigins(
  options: TrustedOriginOptions,
  request?: Request,
): string[] {
  if (options.baseURL !== undefined) {
    try {
      return [new URL(options.baseURL).origin];
    } catch {
      return [];
    }
  }

  if (request === undefined) {
    return [];
  }

  let requestUrl: URL;
  try {
    requestUrl = new URL(request.url);
  } catch {
    return [];
  }

  const origins = new Set<string>();
  origins.add(requestUrl.origin);

  const host = request.headers.get('host');
  if (host !== null && host !== '') {
    origins.add(`${requestUrl.protocol}//${host}`);
  }

  return [...origins];
}
