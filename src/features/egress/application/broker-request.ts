import 'server-only';

import { EgressError } from '../domain/errors.ts';
import {
  assertNoSecretReferenceOutsideHeaders,
  extractSecretReferenceNames,
  renderHeaderValue,
} from '../domain/secret-reference.ts';
import type {
  EgressPrincipal,
  EgressRequest,
  EgressSecretResolver,
} from './ports.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const HEADER_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const FORBIDDEN_HEADER_NAMES = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
]);

function invalidHeaderValueError(): EgressError {
  return new EgressError(
    'INVALID_HEADER_VALUE',
    'Egress header value is invalid.',
  );
}

function forbiddenHeaderError(): EgressError {
  return new EgressError(
    'FORBIDDEN_HEADER',
    'Egress caller header is not allowed.',
  );
}

/** Rejects secret markers in the raw request URL before URL parsing. */
export function assertUrlHasNoSecretReference(rawUrl: string): void {
  assertNoSecretReferenceOutsideHeaders(rawUrl);
}

/** Validates the optional request body, checks secret markers, and caps size. */
export function prepareRequestBody(
  body: EgressRequest['body'],
  maxRequestBytes: number,
): Uint8Array | undefined {
  if (body === undefined) {
    return undefined;
  }

  let bytes: Uint8Array;
  if (typeof body === 'string') {
    assertNoSecretReferenceOutsideHeaders(body);
    bytes = encoder.encode(body);
  } else {
    if (!(body instanceof Uint8Array)) {
      throw new EgressError('TRANSPORT_ERROR', 'Egress request body is invalid.');
    }
    assertNoSecretReferenceOutsideHeaders(decoder.decode(body));
    bytes = body;
  }

  if (bytes.length > maxRequestBytes) {
    throw new EgressError('BODY_TOO_LARGE', 'Egress request body is too large.');
  }
  return bytes;
}

/** Validates caller headers and renders resolved secret references once. */
export async function prepareHeaders(
  principal: EgressPrincipal,
  headers: EgressRequest['headers'],
  secrets: EgressSecretResolver,
  run: <T>(task: () => Promise<T> | T) => Promise<T>,
): Promise<ReadonlyArray<readonly [string, string]>> {
  const entries = Object.entries(headers ?? {});
  const secretNames: string[] = [];
  const seenNames = new Set<string>();

  for (const [name, value] of entries) {
    if (FORBIDDEN_HEADER_NAMES.has(name.toLowerCase())) {
      throw forbiddenHeaderError();
    }
    if (!HEADER_TOKEN.test(name)) {
      throw invalidHeaderValueError();
    }
    if (typeof value !== 'string' || value.includes('\r') || value.includes('\n')) {
      throw invalidHeaderValueError();
    }

    for (const secretName of extractSecretReferenceNames(value)) {
      if (!seenNames.has(secretName)) {
        seenNames.add(secretName);
        secretNames.push(secretName);
      }
    }
  }

  const resolved = new Map<string, string>();
  for (const name of secretNames) {
    const value = await run(() => secrets.resolve(principal, name));
    if (value === null) {
      throw new EgressError(
        'SECRET_UNAVAILABLE',
        'Referenced header secret is unavailable.',
      );
    }
    resolved.set(name, value);
  }

  return entries.map(
    ([name, value]) =>
      [name, renderHeaderValue(value, resolved)] as const,
  );
}
