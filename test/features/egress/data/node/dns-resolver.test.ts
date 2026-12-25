import { describe, expect, it } from 'vitest';
import {
  createNodeHostResolver,
  type LookupHost,
} from '../../../../../src/features/egress/data/node/dns-resolver';

interface LookupCall {
  readonly hostname: string;
  readonly options: { readonly all: true; readonly verbatim: true };
}

describe('T-037 Node host resolver adapter', () => {
  it('requests all families verbatim and maps family 4 and 6 answers', async () => {
    const calls: LookupCall[] = [];
    const lookup: LookupHost = async (hostname, options) => {
      calls.push({ hostname, options });
      return [
        { address: '93.184.216.34', family: 4 },
        { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
      ];
    };
    const resolver = createNodeHostResolver({ lookup });

    const resolved = await resolver.resolve('allowed.test');

    expect(calls).toEqual([
      { hostname: 'allowed.test', options: { all: true, verbatim: true } },
    ]);
    expect(resolved).toEqual([
      { address: '93.184.216.34', family: 4 },
      { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
    ]);
  });

  it('keeps only answers whose family is 4 or 6', async () => {
    const lookup: LookupHost = async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '203.0.113.9', family: 0 },
      { address: '198.51.100.7', family: 2 },
      { address: '2001:db8::1', family: 10 },
      { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
    ];
    const resolver = createNodeHostResolver({ lookup });

    await expect(resolver.resolve('allowed.test')).resolves.toEqual([
      { address: '93.184.216.34', family: 4 },
      { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
    ]);
  });

  it('returns an empty list when lookup yields no answers', async () => {
    const lookup: LookupHost = async () => [];
    const resolver = createNodeHostResolver({ lookup });

    await expect(resolver.resolve('allowed.test')).resolves.toEqual([]);
  });

  it('propagates lookup rejection', async () => {
    const failure = new Error('dns lookup failed');
    const lookup: LookupHost = async () => {
      throw failure;
    };
    const resolver = createNodeHostResolver({ lookup });

    await expect(resolver.resolve('allowed.test')).rejects.toBe(failure);
  });
});
