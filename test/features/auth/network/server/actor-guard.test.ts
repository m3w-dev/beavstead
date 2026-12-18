import { describe, expect, it, vi } from 'vitest';
import { withActor } from '../../../../../src/features/auth/network/server/actor-guard';
import type { ActorRequestContext } from '../../../../../src/features/auth/network/server/actor-guard';
import type { Actor } from '../../../../../src/features/auth/domain/actor';
import type { ActorResolver } from '../../../../../src/features/auth/application/ports';
import { cookieRequest, createRecordingRequestScope } from '../../support/actors';

function makeActor(subject = 'user-1', householdId = 'household-1'): Actor {
  const actor: Actor = {
    subject,
    householdId,
    role: 'member',
    capabilities: ['household:read', 'personal:read'],
    sessionKind: 'personal',
    elevation: null,
  };
  return Object.freeze(actor);
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason?: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('T-B4-07 unauthenticated guard', () => {
  it('returns 401 JSON and never calls the handler when no actor resolves', async () => {
    const scope = createRecordingRequestScope(['trace-07']);
    const resolve = vi.fn(
      async (_cookieHeader: string | null): Promise<Actor | null> => null,
    );
    const resolver: ActorResolver = { resolve };
    const handler = vi.fn(async (): Promise<Response> => new Response('unexpected'));
    const guarded = withActor(
      { resolver, requestScope: scope.requestScope },
      handler,
    );

    const response = await guarded(cookieRequest('beavstead.session_token=stale'));

    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith('beavstead.session_token=stale');
    expect(handler).not.toHaveBeenCalled();
    expect(response.status).toBe(401);
    expect(response.headers.get('content-type')).toMatch(/^application\/json/);
    await expect(response.json()).resolves.toEqual({ error: 'unauthenticated' });
    expect(scope.contexts).toHaveLength(1);
    expect(scope.activeCount()).toBe(0);
    for (const line of scope.logs) {
      expect(line).toContain('trace-07');
    }
  });
});

describe('T-B4-08 authenticated guard', () => {
  it('calls the handler once with the exact actor and trace context and returns its response', async () => {
    const scope = createRecordingRequestScope(['trace-08']);
    const actor = makeActor('user-08');
    const resolver: ActorResolver = { resolve: vi.fn(async () => actor) };
    const expectedResponse = new Response('created', {
      status: 201,
      headers: { 'x-guard-test': 'passthrough' },
    });
    let seenRequest: Request | undefined;
    let seenContext: ActorRequestContext | undefined;
    const handler = vi.fn(async (request: Request, context: ActorRequestContext) => {
      seenRequest = request;
      seenContext = context;
      context.logger.info('handled');
      return expectedResponse;
    });
    const guarded = withActor(
      { resolver, requestScope: scope.requestScope },
      handler,
    );

    const request = cookieRequest('beavstead.session_token=live');
    const response = await guarded(request);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(seenRequest).toBe(request);
    expect(seenContext?.actor).toBe(actor);
    expect(seenContext?.traceId).toBe('trace-08');
    expect(seenContext?.logger).toBe(scope.contexts[0]?.logger);
    expect(response).toBe(expectedResponse);
    expect(response.status).toBe(201);
    expect(response.headers.get('x-guard-test')).toBe('passthrough');
    expect(scope.logs).toContain('[trace-08] handled');
    expect(scope.activeCount()).toBe(0);
  });
});

describe('T-B4-09 trace scope and cookie forwarding', () => {
  it('runs resolution and handling inside the trace scope and forwards cookies or null', async () => {
    const scope = createRecordingRequestScope(['trace-09-a', 'trace-09-b']);
    const actor = makeActor('user-09');
    const seenCookies: (string | null)[] = [];
    const activeDuringResolve: number[] = [];
    const activeDuringHandler: number[] = [];
    const contexts: ActorRequestContext[] = [];
    const resolver: ActorResolver = {
      async resolve(cookieHeader) {
        seenCookies.push(cookieHeader);
        activeDuringResolve.push(scope.activeCount());
        return actor;
      },
    };
    const handler = vi.fn(async (_request: Request, context: ActorRequestContext) => {
      activeDuringHandler.push(scope.activeCount());
      contexts.push(context);
      context.logger.info('handled');
      return new Response('ok');
    });
    const guarded = withActor(
      { resolver, requestScope: scope.requestScope },
      handler,
    );

    const withCookie = await guarded(
      cookieRequest('beavstead.session_token=one; theme=dark'),
    );
    const withoutCookie = await guarded(cookieRequest(null));

    expect(withCookie.status).toBe(200);
    expect(withoutCookie.status).toBe(200);
    expect(seenCookies).toEqual(['beavstead.session_token=one; theme=dark', null]);
    expect(activeDuringResolve).toEqual([1, 1]);
    expect(activeDuringHandler).toEqual([1, 1]);
    expect(handler).toHaveBeenCalledTimes(2);
    expect(contexts[0]?.traceId).toBe('trace-09-a');
    expect(contexts[1]?.traceId).toBe('trace-09-b');
    expect(contexts[0]?.logger).toBe(scope.contexts[0]?.logger);
    expect(contexts[1]?.logger).toBe(scope.contexts[1]?.logger);
    expect(scope.logs).toEqual([
      '[trace-09-a] handled',
      '[trace-09-b] handled',
    ]);
    expect(scope.activeCount()).toBe(0);
  });
});

describe('T-B4-28 concurrent guard isolation', () => {
  it('keeps interleaved requests isolated to their own actor and trace context', async () => {
    const scope = createRecordingRequestScope([
      'trace-concurrent-1',
      'trace-concurrent-2',
    ]);
    const actorA = makeActor('user-a', 'household-a');
    const actorB = makeActor('user-b', 'household-b');

    const resolverGateA = deferred<Actor | null>();
    const resolverGateB = deferred<Actor | null>();
    const resolverEnteredA = deferred<void>();
    const resolverEnteredB = deferred<void>();
    const resolver: ActorResolver = {
      async resolve(cookieHeader) {
        if (cookieHeader === 'actor=a') {
          resolverEnteredA.resolve();
          return resolverGateA.promise;
        }
        if (cookieHeader === 'actor=b') {
          resolverEnteredB.resolve();
          return resolverGateB.promise;
        }
        throw new Error(`unexpected cookie ${String(cookieHeader)}`);
      },
    };

    const handlerGateA = deferred<void>();
    const handlerGateB = deferred<void>();
    const handlerEnteredA = deferred<void>();
    const handlerEnteredB = deferred<void>();
    const handlerContexts = new Map<'a' | 'b' | 'other', ActorRequestContext>();
    const handler = vi.fn(async (_request: Request, context: ActorRequestContext) => {
      const key =
        context.actor === actorA ? 'a' : context.actor === actorB ? 'b' : 'other';
      handlerContexts.set(key, context);
      if (key === 'a') {
        handlerEnteredA.resolve();
        await handlerGateA.promise;
      } else if (key === 'b') {
        handlerEnteredB.resolve();
        await handlerGateB.promise;
      }
      context.logger.info(key === 'a' ? 'handled a' : 'handled b');
      return new Response(`${context.actor.subject}:${context.traceId}`);
    });
    const guarded = withActor(
      { resolver, requestScope: scope.requestScope },
      handler,
    );

    const first = guarded(cookieRequest('actor=a'));
    const second = guarded(cookieRequest('actor=b'));

    await Promise.all([resolverEnteredA.promise, resolverEnteredB.promise]);
    resolverGateB.resolve(actorB);
    resolverGateA.resolve(actorA);
    await Promise.all([handlerEnteredA.promise, handlerEnteredB.promise]);
    handlerGateB.resolve();
    handlerGateA.resolve();

    const [firstResponse, secondResponse] = await Promise.all([first, second]);
    const contextA = handlerContexts.get('a');
    const contextB = handlerContexts.get('b');

    expect(handlerContexts.has('other')).toBe(false);
    expect(contextA?.actor).toBe(actorA);
    expect(contextB?.actor).toBe(actorB);
    expect(contextA?.traceId).not.toBe(contextB?.traceId);
    expect([contextA?.traceId, contextB?.traceId].sort()).toEqual([
      'trace-concurrent-1',
      'trace-concurrent-2',
    ]);
    expect(contextA?.logger).toBe(
      scope.contexts.find((context) => context.traceId === contextA?.traceId)?.logger,
    );
    expect(contextB?.logger).toBe(
      scope.contexts.find((context) => context.traceId === contextB?.traceId)?.logger,
    );
    expect(contextA?.logger).not.toBe(contextB?.logger);
    await expect(firstResponse.text()).resolves.toBe(
      `user-a:${contextA?.traceId}`,
    );
    await expect(secondResponse.text()).resolves.toBe(
      `user-b:${contextB?.traceId}`,
    );
    expect(handler).toHaveBeenCalledTimes(2);
    expect(scope.logs).toContain(`[${contextA?.traceId}] handled a`);
    expect(scope.logs).toContain(`[${contextB?.traceId}] handled b`);
    expect(scope.activeCount()).toBe(0);
  });
});
