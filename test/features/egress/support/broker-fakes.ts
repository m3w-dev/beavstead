import type {
  AllowlistPolicy,
  EgressPrincipal,
  EgressSecretResolver,
  HopRequest,
  HopResponse,
  HopTransport,
  HostResolver,
  ResolvedAddress,
} from '../../../../src/features/egress/application/ports';
import type { Logger } from '../../../../src/shared/observability/logger';

export const ALLOWED_ORIGIN = 'https://allowed.test';
export const PUBLIC_ADDRESS: ResolvedAddress = {
  address: '93.184.216.34',
  family: 4,
};
export const PUBLIC_IPV6_ADDRESS: ResolvedAddress = {
  address: '2606:2800:220:1:248:1893:25c8:1946',
  family: 6,
};
export const PRIVATE_ADDRESS: ResolvedAddress = {
  address: '10.0.0.5',
  family: 4,
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function bytes(value: string): Uint8Array {
  return encoder.encode(value);
}

export function decode(value: Uint8Array): string {
  return decoder.decode(value);
}

async function* yieldChunks(
  parts: readonly Uint8Array[],
): AsyncGenerator<Uint8Array> {
  for (const part of parts) {
    yield part;
  }
}

export function hopResponse(input: {
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: readonly (string | Uint8Array)[];
}): HopResponse {
  const parts = (input.body ?? []).map((part) =>
    typeof part === 'string' ? bytes(part) : part,
  );
  return {
    status: input.status ?? 200,
    headers: input.headers ?? {},
    body: yieldChunks(parts),
  };
}

export function headerValue(
  headers: ReadonlyArray<readonly [string, string]>,
  name: string,
): string | undefined {
  const lowerName = name.toLowerCase();
  const match = headers.find(([key]) => key.toLowerCase() === lowerName);
  return match?.[1];
}

export function headerNames(
  headers: ReadonlyArray<readonly [string, string]>,
): readonly string[] {
  return headers.map(([name]) => name);
}

export type TransportHandler = (
  request: HopRequest,
  index: number,
) => Promise<HopResponse> | HopResponse;

export interface RecordingTransport extends HopTransport {
  readonly requests: readonly HopRequest[];
  setHandler(handler: TransportHandler): void;
}

export function createFakeTransport(
  handler: TransportHandler = () =>
    hopResponse({ status: 200, headers: {}, body: ['ok'] }),
): RecordingTransport {
  const requests: HopRequest[] = [];
  let currentHandler = handler;
  return {
    requests,
    setHandler(next) {
      currentHandler = next;
    },
    async send(request) {
      requests.push(request);
      return currentHandler(request, requests.length - 1);
    },
  };
}

export type ResolverHandler = (
  hostname: string,
) => Promise<readonly ResolvedAddress[]> | readonly ResolvedAddress[];

export interface RecordingHostResolver extends HostResolver {
  readonly hostnames: readonly string[];
  setAddresses(addresses: readonly ResolvedAddress[]): void;
  setHandler(handler: ResolverHandler): void;
}

export function createFakeResolver(
  addresses: readonly ResolvedAddress[] = [PUBLIC_ADDRESS],
): RecordingHostResolver {
  const hostnames: string[] = [];
  let currentHandler: ResolverHandler = () => addresses;
  return {
    hostnames,
    setAddresses(next) {
      currentHandler = () => next;
    },
    setHandler(next) {
      currentHandler = next;
    },
    async resolve(hostname) {
      hostnames.push(hostname);
      return currentHandler(hostname);
    },
  };
}

export type AllowlistHandler = (
  principal: EgressPrincipal,
) => Promise<readonly string[]> | readonly string[];

export interface RecordingAllowlistPolicy extends AllowlistPolicy {
  readonly principals: readonly EgressPrincipal[];
  setOrigins(origins: readonly string[]): void;
  setHandler(handler: AllowlistHandler): void;
}

export function createFakeAllowlist(
  origins: readonly string[] = [ALLOWED_ORIGIN],
): RecordingAllowlistPolicy {
  const principals: EgressPrincipal[] = [];
  let currentHandler: AllowlistHandler = () => origins;
  return {
    principals,
    setOrigins(next) {
      currentHandler = () => next;
    },
    setHandler(next) {
      currentHandler = next;
    },
    async allowedOrigins(principal) {
      principals.push(principal);
      return currentHandler(principal);
    },
  };
}

export interface SecretResolveCall {
  readonly principal: EgressPrincipal;
  readonly name: string;
}

export type SecretHandler = (
  principal: EgressPrincipal,
  name: string,
) => Promise<string | null> | string | null;

export interface RecordingSecretResolver extends EgressSecretResolver {
  readonly calls: readonly SecretResolveCall[];
  setSecrets(secrets: Readonly<Record<string, string | null>>): void;
  setHandler(handler: SecretHandler): void;
}

export function createFakeSecrets(
  secrets: Readonly<Record<string, string | null>> = {},
): RecordingSecretResolver {
  const calls: SecretResolveCall[] = [];
  let currentHandler: SecretHandler = (_principal, name) =>
    secrets[name] ?? null;
  return {
    calls,
    setSecrets(next) {
      currentHandler = (_principal, name) => next[name] ?? null;
    },
    setHandler(next) {
      currentHandler = next;
    },
    async resolve(principal, name) {
      calls.push({ principal, name });
      return currentHandler(principal, name);
    },
  };
}

export type LogLevel = 'info' | 'warn' | 'error';

export interface LogEntry {
  readonly level: LogLevel;
  readonly message: string;
}

export interface RecordingLogger extends Logger {
  readonly entries: readonly LogEntry[];
  infos(): readonly string[];
  warns(): readonly string[];
  errors(): readonly string[];
  messages(): readonly string[];
}

export function createRecordingLogger(): RecordingLogger {
  const entries: LogEntry[] = [];
  return {
    entries,
    info(message) {
      entries.push({ level: 'info', message });
    },
    warn(message) {
      entries.push({ level: 'warn', message });
    },
    error(message) {
      entries.push({ level: 'error', message });
    },
    infos() {
      return entries
        .filter((entry) => entry.level === 'info')
        .map((entry) => entry.message);
    },
    warns() {
      return entries
        .filter((entry) => entry.level === 'warn')
        .map((entry) => entry.message);
    },
    errors() {
      return entries
        .filter((entry) => entry.level === 'error')
        .map((entry) => entry.message);
    },
    messages() {
      return entries.map((entry) => entry.message);
    },
  };
}
