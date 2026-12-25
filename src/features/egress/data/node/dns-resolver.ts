import 'server-only';

import { lookup } from 'node:dns/promises';
import type { HostResolver, ResolvedAddress } from '../../application/ports.ts';

/** Injectable DNS lookup seam used by the Node host resolver adapter. */
export type LookupHost = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<readonly { address: string; family: number }[]>;

const defaultLookup: LookupHost = (hostname, options) =>
  lookup(hostname, options);

/** Creates a host resolver backed by Node's DNS resolver. */
export function createNodeHostResolver(
  deps: { lookup?: LookupHost } = {},
): HostResolver {
  const lookupHost = deps.lookup ?? defaultLookup;

  return {
    async resolve(hostname: string): Promise<readonly ResolvedAddress[]> {
      const answers = await lookupHost(hostname, { all: true, verbatim: true });
      const resolved: ResolvedAddress[] = [];

      for (const answer of answers) {
        if (answer.family === 4 || answer.family === 6) {
          resolved.push({ address: answer.address, family: answer.family });
        }
      }
      return resolved;
    },
  };
}
