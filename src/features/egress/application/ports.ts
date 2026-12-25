import 'server-only';

import type { Logger } from '../../../shared/observability/logger.ts';

/** Caller identity for an outbound egress request. */
export type EgressPrincipal =
  | { readonly kind: 'mod'; readonly householdId: string; readonly modId: string }
  | { readonly kind: 'core'; readonly name: string };

/** One address returned by a host resolver. */
export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

/** Resolves a hostname to candidate addresses for pinning. */
export interface HostResolver {
  resolve(hostname: string): Promise<readonly ResolvedAddress[]>;
}

/** One transport-level request with its pinned destination address. */
export interface HopRequest {
  readonly url: URL;
  readonly method: string;
  readonly headers: ReadonlyArray<readonly [string, string]>;
  readonly body?: Uint8Array;
  readonly pinnedAddress: ResolvedAddress;
  readonly signal: AbortSignal;
}

/** One streamed transport-level response. */
export interface HopResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: AsyncIterable<Uint8Array>;
}

/** Sends a single hop to the pinned address without following redirects. */
export interface HopTransport {
  send(request: HopRequest): Promise<HopResponse>;
}

/** Returns canonical origins allowed for a principal. */
export interface AllowlistPolicy {
  allowedOrigins(principal: EgressPrincipal): Promise<readonly string[]>;
}

/** Resolves one named secret for a principal. */
export interface EgressSecretResolver {
  resolve(principal: EgressPrincipal, name: string): Promise<string | null>;
}

/** Caller-facing egress request. */
export interface EgressRequest {
  readonly principal: EgressPrincipal;
  readonly method: string;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: Uint8Array | string;
}

/** Caller-facing buffered egress response. */
export interface EgressResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

/** Per-broker safety limits. */
export interface EgressLimits {
  readonly timeoutMs: number;
  readonly maxRedirects: number;
  readonly maxRequestBytes: number;
  readonly maxResponseBytes: number;
}

/** Default egress request limits. */
export const DEFAULT_EGRESS_LIMITS: EgressLimits = {
  timeoutMs: 10_000,
  maxRedirects: 3,
  maxRequestBytes: 1_048_576,
  maxResponseBytes: 1_048_576,
};

/** Single entrypoint for egress requests. */
export interface EgressBroker {
  send(request: EgressRequest): Promise<EgressResponse>;
}

/** Collaborators required to construct an egress broker. */
export interface EgressBrokerDependencies {
  readonly resolver: HostResolver;
  readonly transport: HopTransport;
  readonly allowlist: AllowlistPolicy;
  readonly secrets: EgressSecretResolver;
  readonly logger: Logger;
  readonly limits?: Partial<EgressLimits>;
}
