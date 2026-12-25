import 'server-only';

import type { ResolvedAddress } from '../../application/ports.ts';

/** One address entry returned by the pinned Node lookup adapter. */
export interface PinnedLookupAddress {
  readonly address: string;
  readonly family: number;
}

/** Callback-style lookup compatible with Node's `net` lookup option. */
export type PinnedLookup = (
  hostname: string,
  options: { readonly all?: boolean } | undefined,
  callback: (
    error: NodeJS.ErrnoException | null,
    address: string | PinnedLookupAddress[],
    family?: number,
  ) => void,
) => void;

/** Creates a Node-compatible lookup that always returns the pinned address. */
export function createPinnedLookup(pinned: ResolvedAddress): PinnedLookup {
  return (_hostname, options, callback) => {
    if (options?.all === true) {
      callback(null, [{ address: pinned.address, family: pinned.family }]);
      return;
    }
    callback(null, pinned.address, pinned.family);
  };
}
