import { describe, expect, it } from 'vitest';
import type { ResolvedAddress } from '../../../../../src/features/egress/application/ports';
import { createPinnedLookup } from '../../../../../src/features/egress/data/node/pinned-lookup';

interface LookupResult {
  readonly err: unknown;
  readonly address: unknown;
  readonly family: number | undefined;
}

type NodeLookupCall = (
  hostname: string,
  options: { readonly all?: boolean },
  callback: (err: unknown, address?: unknown, family?: number) => void,
) => void;

function invokeLookup(
  pinned: ResolvedAddress,
  options: { readonly all?: boolean },
): Promise<LookupResult> {
  const lookup = createPinnedLookup(pinned) as unknown as NodeLookupCall;
  return new Promise<LookupResult>((resolve, reject) => {
    try {
      lookup('broker-test.local', options, (err, address, family) => {
        resolve({ err, address, family });
      });
    } catch (error) {
      reject(error);
    }
  });
}

describe('T-037 pinned Node lookup adapter', () => {
  it('returns a one-entry address array when options.all is true', async () => {
    const pinned: ResolvedAddress = { address: '93.184.216.34', family: 4 };

    const result = await invokeLookup(pinned, { all: true });

    expect(result.err).toBeNull();
    expect(result.address).toEqual([{ address: '93.184.216.34', family: 4 }]);
  });

  it('returns the singular address and family when options.all is falsy', async () => {
    const pinned: ResolvedAddress = {
      address: '2606:2800:220:1:248:1893:25c8:1946',
      family: 6,
    };

    for (const options of [{}, { all: false }]) {
      const result = await invokeLookup(pinned, options);
      expect(result.err).toBeNull();
      expect(result.address).toBe(pinned.address);
      expect(result.family).toBe(6);
    }
  });
});
