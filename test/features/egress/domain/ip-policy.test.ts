import { describe, expect, it } from 'vitest';
import {
  assertAllowedEgressAddress,
  isAllowedEgressAddress,
} from '../../../../src/features/egress/domain/ip-policy';
import { expectEgressError } from '../support/egress-error';
import {
  IPV4_ALLOWED_ADDRESSES,
  IPV4_DENIED_ADDRESSES,
  IPV4_MAPPED_DENIED_ADDRESSES,
  IPV6_ALLOWED_ADDRESSES,
  IPV6_DENIED_ADDRESSES,
  ZONED_IPV6_DENIED_ADDRESSES,
} from '../support/address-corpus';

function expectVerdict(address: string, allowed: boolean): void {
  expect(isAllowedEgressAddress(address)).toBe(allowed);
  if (allowed) {
    expect(() => assertAllowedEgressAddress(address)).not.toThrow();
  } else {
    expectEgressError(() => assertAllowedEgressAddress(address), 'ADDRESS_DENIED');
  }
}

describe('T-030 IPv4 address policy', () => {
  it.each(IPV4_DENIED_ADDRESSES)('denies special-purpose IPv4 %s', (address) => {
    expectVerdict(address, false);
  });

  it.each(IPV4_ALLOWED_ADDRESSES)('allows public IPv4 %s', (address) => {
    expectVerdict(address, true);
  });
});

describe('T-031 IPv6, IPv4-mapped, and zoned address policy', () => {
  it.each(IPV6_DENIED_ADDRESSES)('denies IPv6 %s', (address) => {
    expectVerdict(address, false);
  });

  it.each(IPV4_MAPPED_DENIED_ADDRESSES)(
    'denies IPv4-mapped %s unconditionally',
    (address) => {
      expectVerdict(address, false);
    },
  );

  it.each(ZONED_IPV6_DENIED_ADDRESSES)(
    'denies zoned link-local %s after zone removal',
    (address) => {
      expectVerdict(address, false);
    },
  );

  it.each(IPV6_ALLOWED_ADDRESSES)('allows public IPv6 %s', (address) => {
    expectVerdict(address, true);
  });
});

describe('T-032 address policy is unconditional and profile-independent', () => {
  it.each([
    ['private IPv4', '10.0.0.7'],
    ['loopback IPv4', '127.0.0.2'],
    ['link-local metadata IPv4', '169.254.169.254'],
    ['CGNAT IPv4', '100.64.0.7'],
    ['unique local IPv6', 'fd00::1'],
    ['IPv4-mapped private', '::ffff:10.0.0.7'],
    ['IPv4-mapped public', '::ffff:93.184.216.34'],
  ])(
    'always denies %s (%s) with no self-hosted exception',
    (_label, address) => {
      expect(isAllowedEgressAddress(address)).toBe(false);
      expectEgressError(() => assertAllowedEgressAddress(address), 'ADDRESS_DENIED');
    },
  );
});
