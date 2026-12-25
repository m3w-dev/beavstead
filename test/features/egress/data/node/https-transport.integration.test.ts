import { createServer } from 'node:https';
import type { TLSSocket } from 'node:tls';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createNodeHopTransport } from '../../../../../src/features/egress/data/node/https-transport';
import { bytes } from '../../support/broker-fakes';
import { expectEgressErrorAsync } from '../../support/egress-error';
import {
  BROKER_TEST_CERT_PEM,
  BROKER_TEST_KEY_PEM,
} from '../../support/tls-fixture';

interface ObservedRequest {
  readonly sni: string | false | null;
  readonly host: string | undefined;
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly body: Buffer;
  readonly remoteAddress: string | undefined;
  readonly contentType: string | undefined;
  readonly xTest: string | undefined;
}

let server: ReturnType<typeof createServer> | undefined;
let port = 0;
let requestCount = 0;
let observations: ObservedRequest[] = [];
let streamClosed: Promise<void> | undefined;

function withinMs<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  });
}

function listeningPort(): number {
  if (server === undefined || port === 0) {
    throw new Error('TLS test server was not started');
  }
  return port;
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value.join(', ') : value;
}

describe('T-036 node HTTPS hop transport (integration)', () => {
  beforeAll(async () => {
    const created = createServer(
      { cert: BROKER_TEST_CERT_PEM, key: BROKER_TEST_KEY_PEM },
      (req, res) => {
        requestCount += 1;
        if (req.url === '/stream') {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          streamClosed = new Promise<void>((resolve) => {
            res.once('close', () => resolve());
          });
          res.write('partial');
          return;
        }
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          const socket = req.socket as TLSSocket;
          observations.push({
            sni: socket.servername,
            host: headerValue(req.headers.host),
            method: req.method,
            url: req.url,
            body: Buffer.concat(chunks),
            remoteAddress: req.socket.remoteAddress,
            contentType: headerValue(req.headers['content-type']),
            xTest: headerValue(req.headers['x-test']),
          });
          res.statusCode = 201;
          res.setHeader('Content-Type', 'text/plain');
          res.setHeader('X-Test', 'header-value');
          res.setHeader('Set-Cookie', ['a=1; Path=/', 'b=2; Path=/']);
          res.end('response-body');
        });
      },
    );
    created.on('tlsClientError', () => {});
    await new Promise<void>((resolve) => {
      created.listen(0, '127.0.0.1', resolve);
    });
    const address = created.address();
    if (address === null || typeof address === 'string') {
      throw new Error('TLS test server has no TCP address');
    }
    server = created;
    port = address.port;
  });

  beforeEach(() => {
    requestCount = 0;
    observations = [];
    streamClosed = undefined;
  });

  afterAll(async () => {
    if (server === undefined) {
      return;
    }
    const closing = server;
    server = undefined;
    closing.closeAllConnections();
    await new Promise<void>((resolve) => closing.close(() => resolve()));
  }, 30_000);

  it(
    'pins the connection while preserving hostname, SNI, method, path, headers, and body',
    async () => {
      const transport = createNodeHopTransport({ ca: BROKER_TEST_CERT_PEM });
      const controller = new AbortController();

      const response = await transport.send({
        url: new URL(`https://broker-test.local:${listeningPort()}/hello?x=1`),
        method: 'POST',
        headers: [
          ['content-type', 'text/plain'],
          ['x-test', '1'],
        ],
        body: bytes('request-payload'),
        pinnedAddress: { address: '127.0.0.1', family: 4 },
        signal: controller.signal,
      });

      expect(response.status).toBe(201);
      for (const name of Object.keys(response.headers)) {
        expect(name).toBe(name.toLowerCase());
      }
      expect(response.headers['content-type']).toBe('text/plain');
      expect(response.headers['x-test']).toBe('header-value');
      expect(response.headers['set-cookie']).toBe(
        'a=1; Path=/, b=2; Path=/',
      );

      const chunks: Uint8Array[] = [];
      for await (const chunk of response.body) {
        chunks.push(chunk);
      }
      expect(chunks.every((chunk) => chunk instanceof Uint8Array)).toBe(true);
      expect(
        Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString(
          'utf8',
        ),
      ).toBe('response-body');

      expect(observations).toHaveLength(1);
      const observed = observations[0]!;
      expect(observed.sni).toBe('broker-test.local');
      expect(observed.host).toBe(`broker-test.local:${port}`);
      expect(observed.method).toBe('POST');
      expect(observed.url).toBe('/hello?x=1');
      expect(observed.body.equals(Buffer.from(bytes('request-payload')))).toBe(
        true,
      );
      expect(observed.remoteAddress).toBe('127.0.0.1');
      expect(observed.contentType).toBe('text/plain');
      expect(observed.xTest).toBe('1');
    },
    30_000,
  );

  it(
    'rejects a certificate hostname mismatch as TRANSPORT_ERROR without invoking the handler',
    async () => {
      const transport = createNodeHopTransport({ ca: BROKER_TEST_CERT_PEM });
      const controller = new AbortController();

      const error = await expectEgressErrorAsync(
        () =>
          transport.send({
            url: new URL(`https://wrong-host.local:${listeningPort()}/`),
            method: 'GET',
            headers: [],
            pinnedAddress: { address: '127.0.0.1', family: 4 },
            signal: controller.signal,
          }),
        'TRANSPORT_ERROR',
      );

      expect(error.message).not.toContain('wrong-host.local');
      expect(error.cause).toBeUndefined();
      expect(requestCount).toBe(0);
      expect(observations).toHaveLength(0);
    },
    30_000,
  );

  it(
    'destroys the Node response when the request signal aborts after headers without body iteration',
    async () => {
      const transport = createNodeHopTransport({ ca: BROKER_TEST_CERT_PEM });
      const controller = new AbortController();

      const response = await transport.send({
        url: new URL(`https://broker-test.local:${listeningPort()}/stream`),
        method: 'GET',
        headers: [],
        pinnedAddress: { address: '127.0.0.1', family: 4 },
        signal: controller.signal,
      });

      expect(response.status).toBe(200);
      expect(streamClosed).toBeDefined();

      let closed = false;
      void streamClosed!.then(() => {
        closed = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(closed).toBe(false);

      controller.abort();

      await withinMs(
        streamClosed!,
        1_000,
        'server response remained open after abort',
      );
      expect(controller.signal.aborted).toBe(true);
      expect(response.body).toBeDefined();
    },
    30_000,
  );
});
