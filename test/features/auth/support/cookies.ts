/** Read a response body without consuming the original. */
export async function readJson<T = unknown>(response: Response): Promise<T> {
  return (await response.clone().json()) as T;
}

/** Join every `Set-Cookie` pair into one `Cookie` request header value. */
export function sessionCookieHeader(response: Response): string {
  const pairs: string[] = [];
  for (const cookie of response.headers.getSetCookie()) {
    const pair = cookie.split(';', 1)[0];
    if (pair !== undefined && pair.length > 0) {
      pairs.push(pair);
    }
  }

  if (pairs.length === 0) {
    throw new Error('response did not set a session cookie');
  }

  return pairs.join('; ');
}

/** Pull the raw session token out of a sign-in response body. */
export async function signInToken(response: Response): Promise<string> {
  const body = await readJson<{ token?: unknown }>(response);
  if (typeof body.token !== 'string') {
    throw new Error('sign-in response did not include a string token');
  }
  return body.token;
}

/** One parsed `Set-Cookie` header. */
export interface ParsedSetCookie {
  /** Cookie name, such as `beavstead.session_token`. */
  readonly name: string;
  /** Raw, still percent-encoded cookie value. */
  readonly value: string;
  /** Lower-cased attribute names mapped to their values or `true` for flags. */
  readonly attributes: ReadonlyMap<string, string | true>;
  /** The original header value. */
  readonly raw: string;
}

function parseSetCookie(raw: string): ParsedSetCookie {
  const parts = raw.split(';');
  const pair = parts[0];
  if (pair === undefined) {
    throw new Error(`malformed Set-Cookie header: ${raw}`);
  }

  const separator = pair.indexOf('=');
  if (separator < 1) {
    throw new Error(`malformed Set-Cookie pair: ${pair}`);
  }

  const attributes = new Map<string, string | true>();
  for (const part of parts.slice(1)) {
    const attribute = part.trim();
    if (attribute === '') {
      continue;
    }

    const equals = attribute.indexOf('=');
    if (equals < 0) {
      attributes.set(attribute.toLowerCase(), true);
      continue;
    }

    attributes.set(
      attribute.slice(0, equals).toLowerCase(),
      attribute.slice(equals + 1),
    );
  }

  return {
    name: pair.slice(0, separator).trim(),
    value: pair.slice(separator + 1).trim(),
    attributes,
    raw,
  };
}

/** Parse every `Set-Cookie` header on a response. */
export function parseSetCookies(response: Response): ParsedSetCookie[] {
  return response.headers.getSetCookie().map(parseSetCookie);
}

/** The response's session cookie, or a descriptive error when absent. */
export function sessionCookie(response: Response): ParsedSetCookie {
  const cookie = parseSetCookies(response).find((candidate) =>
    candidate.name.includes('session_token'),
  );
  if (cookie === undefined) {
    throw new Error('response did not set a session cookie');
  }
  return cookie;
}

/**
 * Extract the raw session token from a signed session cookie.
 *
 * Better Auth signs cookies as `<token>.<signature>` and percent-encodes the
 * result, so the raw token is the prefix before the final dot.
 */
export function sessionTokenFromCookie(response: Response): string {
  const cookie = sessionCookie(response);
  let decoded: string;
  try {
    decoded = decodeURIComponent(cookie.value);
  } catch {
    throw new Error(`session cookie value is not percent-encoded: ${cookie.value}`);
  }

  const signatureStart = decoded.lastIndexOf('.');
  const token = signatureStart < 1 ? decoded : decoded.slice(0, signatureStart);
  if (token === '') {
    throw new Error('session cookie did not contain a token');
  }
  return token;
}

/** Request credentials and cookies captured from a successful sign-in. */
export interface SessionCredentials {
  readonly response: Response;
  /** Joinable `Cookie` request header for this session. */
  readonly cookie: string;
  /** Raw session token, with the cookie signature removed. */
  readonly token: string;
  /** Every cookie the response set. */
  readonly cookies: readonly ParsedSetCookie[];
}

/** Read the session credentials from a successful sign-in response. */
export function sessionCredentials(response: Response): SessionCredentials {
  return {
    response,
    cookie: sessionCookieHeader(response),
    token: sessionTokenFromCookie(response),
    cookies: parseSetCookies(response),
  };
}
