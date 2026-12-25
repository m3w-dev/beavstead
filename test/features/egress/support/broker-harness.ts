import { createEgressBroker } from '../../../../src/features/egress/application/broker';
import type {
  EgressBroker,
  EgressBrokerDependencies,
  EgressLimits,
  EgressPrincipal,
  EgressRequest,
  ResolvedAddress,
} from '../../../../src/features/egress/application/ports';
import {
  ALLOWED_ORIGIN,
  PUBLIC_ADDRESS,
  createFakeAllowlist,
  createFakeResolver,
  createFakeSecrets,
  createFakeTransport,
  createRecordingLogger,
} from './broker-fakes';
import type {
  RecordingAllowlistPolicy,
  RecordingHostResolver,
  RecordingLogger,
  RecordingSecretResolver,
  RecordingTransport,
} from './broker-fakes';

export const DEFAULT_PRINCIPAL: EgressPrincipal = {
  kind: 'mod',
  householdId: 'household-1',
  modId: 'mod-1',
};

export interface BrokerHarnessOptions {
  readonly allowlist?: readonly string[];
  readonly addresses?: readonly ResolvedAddress[];
  readonly secrets?: Readonly<Record<string, string | null>>;
  readonly limits?: Partial<EgressLimits>;
}

export interface BrokerHarness {
  readonly broker: EgressBroker;
  readonly deps: EgressBrokerDependencies;
  readonly transport: RecordingTransport;
  readonly resolver: RecordingHostResolver;
  readonly allowlist: RecordingAllowlistPolicy;
  readonly secrets: RecordingSecretResolver;
  readonly logger: RecordingLogger;
}

export function createBrokerHarness(
  options: BrokerHarnessOptions = {},
): BrokerHarness {
  const resolver = createFakeResolver(options.addresses ?? [PUBLIC_ADDRESS]);
  const transport = createFakeTransport();
  const allowlist = createFakeAllowlist(options.allowlist ?? [ALLOWED_ORIGIN]);
  const secrets = createFakeSecrets(options.secrets ?? {});
  const logger = createRecordingLogger();
  const deps: EgressBrokerDependencies = {
    resolver,
    transport,
    allowlist,
    secrets,
    logger,
    ...(options.limits === undefined ? {} : { limits: options.limits }),
  };
  return {
    broker: createEgressBroker(deps),
    deps,
    transport,
    resolver,
    allowlist,
    secrets,
    logger,
  };
}

export function egressRequest(
  overrides: Partial<EgressRequest> = {},
): EgressRequest {
  return {
    principal: DEFAULT_PRINCIPAL,
    method: 'GET',
    url: 'https://allowed.test/resource',
    ...overrides,
  };
}
