import 'server-only';

import { createActorFromSession } from '../domain/actor.ts';
import type { ActorResolver, SessionReader } from './ports.ts';

export type { ActorResolver, SessionReader } from './ports.ts';

/** Collaborators used to resolve actors for requests. */
export interface ActorServiceDependencies {
  sessions: SessionReader;
}

/** Build an actor resolver backed by a session reader. */
export function createActorResolver({
  sessions,
}: ActorServiceDependencies): ActorResolver {
  return {
    async resolve(cookieHeader: string | null) {
      const claims = await sessions.read(cookieHeader);
      return createActorFromSession(claims);
    },
  };
}
