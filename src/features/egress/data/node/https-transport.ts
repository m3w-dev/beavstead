import 'server-only';

import { request as httpsRequest } from 'node:https';
import type { RequestOptions } from 'node:https';
import type {
  ClientRequest,
  IncomingHttpHeaders,
  IncomingMessage,
} from 'node:http';
import { urlToHttpOptions } from 'node:url';
import type {
  HopRequest,
  HopResponse,
  HopTransport,
} from '../../application/ports.ts';
import { EgressError } from '../../domain/errors.ts';
import { createPinnedLookup } from './pinned-lookup.ts';

/** Options for the Node HTTPS hop transport. */
export interface NodeHopTransportOptions {
  readonly ca?: string | Buffer;
}

function transportFailure(signal: AbortSignal): EgressError {
  if (signal.aborted) {
    return new EgressError('TIMEOUT', 'Egress request timed out.');
  }
  return new EgressError('TRANSPORT_ERROR', 'Egress transport failed.');
}

function headersFromPairs(
  pairs: HopRequest['headers'],
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of pairs) {
    headers[name] = value;
  }
  return headers;
}

function normalizeResponseHeaders(
  headers: IncomingHttpHeaders,
): Record<string, string> {
  const normalized: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) {
      continue;
    }
    normalized[name.toLowerCase()] = Array.isArray(value)
      ? value.join(', ')
      : value;
  }
  return normalized;
}

async function* streamBody(
  response: IncomingMessage,
): AsyncGenerator<Uint8Array, void, void> {
  try {
    for await (const chunk of response) {
      const bytes =
        chunk instanceof Uint8Array
          ? chunk
          : Buffer.from(chunk as Uint8Array);
      yield bytes;
    }
  } finally {
    response.destroy();
  }
}

/** Creates the Node HTTPS hop transport with pinned-address DNS lookup. */
export function createNodeHopTransport(
  transportOptions: NodeHopTransportOptions = {},
): HopTransport {
  return {
    send(hopRequest: HopRequest): Promise<HopResponse> {
      return new Promise<HopResponse>((resolve, reject) => {
        let settled = false;

        const rejectFailure = () => {
          if (settled) {
            return;
          }
          settled = true;
          reject(transportFailure(hopRequest.signal));
        };

        const urlOptions = urlToHttpOptions(hopRequest.url);
        const options: RequestOptions = {
          ...urlOptions,
          method: hopRequest.method,
          headers: headersFromPairs(hopRequest.headers),
          agent: false,
          signal: hopRequest.signal,
          lookup: createPinnedLookup(hopRequest.pinnedAddress),
          ...(transportOptions.ca === undefined
            ? {}
            : { ca: transportOptions.ca }),
        };

        let clientRequest: ClientRequest;
        try {
          clientRequest = httpsRequest(options, (response) => {
            if (settled) {
              response.destroy();
              return;
            }
            settled = true;
            response.on('error', () => {});
            const abortResponse = () => {
              response.destroy();
            };
            if (hopRequest.signal.aborted) {
              response.destroy();
            } else {
              hopRequest.signal.addEventListener('abort', abortResponse, {
                once: true,
              });
              response.once('close', () => {
                hopRequest.signal.removeEventListener('abort', abortResponse);
              });
            }
            resolve({
              status: response.statusCode ?? 0,
              headers: normalizeResponseHeaders(response.headers),
              body: streamBody(response),
            });
          });
        } catch {
          rejectFailure();
          return;
        }

        clientRequest.on('error', rejectFailure);

        try {
          if (hopRequest.body !== undefined) {
            clientRequest.write(hopRequest.body);
          }
          clientRequest.end();
        } catch {
          clientRequest.destroy();
          rejectFailure();
        }
      });
    },
  };
}
