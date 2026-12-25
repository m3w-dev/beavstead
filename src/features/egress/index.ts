import 'server-only';

import type { Logger } from '../../shared/observability/logger.ts';
import { createEgressBroker } from './application/broker.ts';
import {
  DEFAULT_EGRESS_LIMITS,
  type AllowlistPolicy,
  type EgressBroker,
  type EgressBrokerDependencies,
  type EgressLimits,
  type EgressPrincipal,
  type EgressRequest,
  type EgressResponse,
  type EgressSecretResolver,
  type HopRequest,
  type HopResponse,
  type HopTransport,
  type HostResolver,
  type ResolvedAddress,
} from './application/ports.ts';
import { createCoreAllowlistPolicy } from './data/core-allowlist.ts';
import {
  createNodeHostResolver,
  type LookupHost,
} from './data/node/dns-resolver.ts';
import {
  createNodeHopTransport,
  type NodeHopTransportOptions,
} from './data/node/https-transport.ts';
import { createPinnedLookup } from './data/node/pinned-lookup.ts';
import { createManifestAllowlistPolicy } from './data/postgres/manifest-allowlist-policy.ts';
import { EgressError, type EgressErrorCode } from './domain/errors.ts';
import {
  assertAllowedEgressAddress,
  isAllowedEgressAddress,
} from './domain/ip-policy.ts';
import {
  canonicalOriginOf,
  isOriginAllowed,
  normalizeAllowlist,
  normalizeAllowlistEntry,
  resolveSameOriginRedirect,
  validateEgressUrl,
} from './domain/url-policy.ts';

export { createEgressBroker, EgressError, DEFAULT_EGRESS_LIMITS };
export type { EgressErrorCode };
export type {
  AllowlistPolicy,
  EgressBroker,
  EgressBrokerDependencies,
  EgressLimits,
  EgressPrincipal,
  EgressRequest,
  EgressResponse,
  EgressSecretResolver,
  HopRequest,
  HopResponse,
  HopTransport,
  HostResolver,
  ResolvedAddress,
};
export {
  createPinnedLookup,
  createNodeHostResolver,
  createNodeHopTransport,
  createManifestAllowlistPolicy,
  createCoreAllowlistPolicy,
};
export type { LookupHost, NodeHopTransportOptions };
export {
  assertAllowedEgressAddress,
  isAllowedEgressAddress,
  canonicalOriginOf,
  isOriginAllowed,
  normalizeAllowlist,
  normalizeAllowlistEntry,
  resolveSameOriginRedirect,
  validateEgressUrl,
};

/** Options for the core egress broker composition. */
export interface CreateCoreEgressBrokerOptions {
  readonly logger: Logger;
  readonly limits?: Partial<EgressLimits>;
}

/** Creates the standard core egress broker from production adapters. */
export function createCoreEgressBroker(
  options: CreateCoreEgressBrokerOptions,
): EgressBroker {
  return createEgressBroker({
    resolver: createNodeHostResolver(),
    transport: createNodeHopTransport(),
    allowlist: createCoreAllowlistPolicy(),
    secrets: {
      resolve: async () => null,
    },
    logger: options.logger,
    ...(options.limits === undefined ? {} : { limits: options.limits }),
  });
}
