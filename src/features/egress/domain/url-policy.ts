import { EgressError } from './errors.ts';
import { assertNoSecretReferenceOutsideHeaders } from './secret-reference.ts';

function invalidUrlError(cause?: unknown): EgressError {
  return new EgressError('INVALID_URL', 'Egress URL is invalid.', { cause });
}

function invalidAllowlistEntryError(cause?: unknown): EgressError {
  return new EgressError(
    'INVALID_ALLOWLIST_ENTRY',
    'Allowlist entry must be a canonical https origin.',
    { cause },
  );
}

/** Validates a raw egress URL and returns its parsed form. */
export function validateEgressUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch (error) {
    throw invalidUrlError(error);
  }

  if (url.protocol !== 'https:') {
    throw new EgressError('HTTPS_REQUIRED', 'Egress URL must use https.');
  }
  if (url.username !== '' || url.password !== '') {
    throw new EgressError(
      'USERINFO_NOT_ALLOWED',
      'Egress URL must not contain userinfo.',
    );
  }
  if (url.port !== '') {
    throw new EgressError(
      'PORT_NOT_ALLOWED',
      'Egress URL must use the default https port.',
    );
  }
  if (url.hostname === '' || url.hostname.includes('*')) {
    throw invalidUrlError();
  }
  return url;
}

/** Returns the canonical `https://host` origin for a parsed URL. */
export function canonicalOriginOf(url: URL): string {
  if (url.protocol !== 'https:') {
    throw new EgressError('HTTPS_REQUIRED', 'Origin must use https.');
  }
  if (url.port !== '') {
    throw new EgressError(
      'PORT_NOT_ALLOWED',
      'Origin must use the default https port.',
    );
  }

  const rawHost = url.hostname.toLowerCase();
  if (rawHost === '' || rawHost.includes('*')) {
    throw invalidUrlError();
  }
  const host = rawHost.endsWith('.') ? rawHost.slice(0, -1) : rawHost;
  if (host === '' || host.endsWith('.')) {
    throw invalidUrlError();
  }
  return `https://${host}`;
}

/** Normalizes one manifest allowlist entry to a canonical https origin. */
export function normalizeAllowlistEntry(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw invalidAllowlistEntryError();
  }
  if (raw.includes('?') || raw.includes('#')) {
    throw invalidAllowlistEntryError();
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch (error) {
    throw invalidAllowlistEntryError(error);
  }

  if (
    url.protocol !== 'https:' ||
    url.username !== '' ||
    url.password !== '' ||
    url.port !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== '' ||
    url.hostname === '' ||
    url.hostname.includes('*')
  ) {
    throw invalidAllowlistEntryError();
  }

  try {
    return canonicalOriginOf(url);
  } catch (error) {
    throw invalidAllowlistEntryError(error);
  }
}

/** Normalizes every manifest entry, invalidating the whole list on any error. */
export function normalizeAllowlist(entries: unknown): readonly string[] {
  if (!Array.isArray(entries)) {
    throw invalidAllowlistEntryError();
  }

  const normalized: string[] = [];
  for (const entry of entries) {
    normalized.push(normalizeAllowlistEntry(entry));
  }
  return normalized;
}

/** Exact canonical origin membership check. */
export function isOriginAllowed(
  origin: string,
  allowlist: readonly string[],
): boolean {
  return allowlist.includes(origin);
}

/** Resolves a redirect location and requires it to remain on the current origin. */
export function resolveSameOriginRedirect(
  currentUrl: URL,
  location: string,
): URL {
  if (location.trim() === '') {
    throw new EgressError(
      'REDIRECT_NOT_ALLOWED',
      'Redirect location is not allowed.',
    );
  }

  assertNoSecretReferenceOutsideHeaders(location);

  try {
    const target = new URL(location, currentUrl);
    validateEgressUrl(target.href);
    if (canonicalOriginOf(target) !== canonicalOriginOf(currentUrl)) {
      throw new EgressError(
        'REDIRECT_NOT_ALLOWED',
        'Redirect location must stay on the same origin.',
      );
    }
    return target;
  } catch (error) {
    if (
      error instanceof EgressError &&
      error.code === 'SECRET_REF_OUTSIDE_HEADERS'
    ) {
      throw error;
    }
    throw new EgressError(
      'REDIRECT_NOT_ALLOWED',
      'Redirect location is not allowed.',
      { cause: error },
    );
  }
}
