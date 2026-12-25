import 'server-only';

import { EgressError } from '../domain/errors.ts';
import { assertAllowedEgressAddress } from '../domain/ip-policy.ts';
import { timeoutError, transportError } from './broker-deadline.ts';
import type {
  HopResponse,
  HopTransport,
  HostResolver,
  ResolvedAddress,
} from './ports.ts';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const IPV4_LITERAL = /^(?:\d{1,3}\.){3}\d{1,3}$/;

type Race = <T>(task: () => Promise<T> | T) => Promise<T>;

function addressDeniedError(): EgressError {
  return new EgressError('ADDRESS_DENIED', 'Egress address is not allowed.');
}

function isIpv4Literal(hostname: string): boolean {
  if (!IPV4_LITERAL.test(hostname)) {
    return false;
  }
  return hostname
    .split('.')
    .every((part) => Number(part) >= 0 && Number(part) <= 255);
}

function ipLiteralOf(
  hostname: string,
): { readonly address: string; readonly family: 4 | 6 } | null {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    const address = hostname.slice(1, -1);
    return address.includes(':') ? { address, family: 6 } : null;
  }
  if (isIpv4Literal(hostname)) {
    return { address: hostname, family: 4 };
  }
  return null;
}

/** Whether a status code is a redirect status recognized by the broker. */
export function isRedirectStatus(status: number): boolean {
  return REDIRECT_STATUSES.has(status);
}

/** Reads one response header case-insensitively. */
export function readResponseHeader(
  headers: Readonly<Record<string, string>>,
  name: string,
): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      return value;
    }
  }
  return undefined;
}

/** Computes method and body state for the next redirect hop. */
export function adjustRedirectState(
  status: number,
  method: string,
  body: Uint8Array | undefined,
): { readonly method: string; readonly body: Uint8Array | undefined } {
  if (status === 303) {
    return {
      method: method.toUpperCase() === 'HEAD' ? 'HEAD' : 'GET',
      body: undefined,
    };
  }
  if (status === 307 || status === 308) {
    return { method, body };
  }
  if (method.toUpperCase() === 'POST') {
    return { method: 'GET', body: undefined };
  }
  return { method, body };
}

/** Resolves and validates the single address pinned for every hop. */
export async function resolvePinnedAddress(
  hostname: string,
  resolver: HostResolver,
  run: Race,
  isTimedOut: () => boolean,
): Promise<ResolvedAddress> {
  const literal = ipLiteralOf(hostname);
  if (literal !== null) {
    assertAllowedEgressAddress(literal.address);
    return literal;
  }

  let answers: readonly ResolvedAddress[];
  try {
    answers = await run(() => resolver.resolve(hostname));
  } catch {
    throw isTimedOut() ? timeoutError() : transportError();
  }

  if (answers.length === 0) {
    throw addressDeniedError();
  }
  for (const answer of answers) {
    if (answer.family !== 4 && answer.family !== 6) {
      throw addressDeniedError();
    }
    assertAllowedEgressAddress(answer.address);
  }
  return answers[0]!;
}

function isAsyncIterable(value: unknown): value is AsyncIterable<Uint8Array> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { [Symbol.asyncIterator]?: unknown })[
      Symbol.asyncIterator
    ] === 'function'
  );
}

function isHopResponse(value: unknown): value is HopResponse {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Partial<HopResponse>;
  if (
    typeof candidate.status !== 'number' ||
    !Number.isInteger(candidate.status) ||
    candidate.status < 100 ||
    candidate.status > 599
  ) {
    return false;
  }
  if (
    typeof candidate.headers !== 'object' ||
    candidate.headers === null ||
    Array.isArray(candidate.headers)
  ) {
    return false;
  }
  for (const headerValue of Object.values(candidate.headers)) {
    if (typeof headerValue !== 'string') {
      return false;
    }
  }
  return isAsyncIterable(candidate.body);
}

/** Sends one hop and converts transport failures to static EgressErrors. */
export async function sendHop(
  transport: HopTransport,
  request: Parameters<HopTransport['send']>[0],
  run: Race,
  isTimedOut: () => boolean,
): Promise<HopResponse> {
  let response: unknown;
  try {
    response = await run(() => transport.send(request));
  } catch {
    throw isTimedOut() ? timeoutError() : transportError();
  }
  if (!isHopResponse(response)) {
    throw transportError();
  }
  return response;
}

export {
  cancelResponseBody,
  discardResponseBody,
  readFinalBody,
} from './broker-body.ts';
