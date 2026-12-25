export interface AddressCorpusEntry {
  readonly address: string;
  readonly allowed: boolean;
}

export const IPV4_DENIED_ADDRESSES = [
  '10.0.0.7',
  '172.16.0.9',
  '192.168.1.4',
  '127.0.0.2',
  '169.254.169.254',
  '0.0.0.0',
  '224.0.0.1',
  '100.64.0.7',
  '192.0.0.8',
  '192.0.2.1',
  '198.51.100.5',
  '203.0.113.9',
  '198.18.0.5',
  '198.19.0.5',
  '192.31.196.1',
  '192.52.193.1',
  '192.88.99.1',
  '192.175.48.1',
  '240.0.0.1',
  '255.255.255.255',
] as const;

export const IPV4_ALLOWED_ADDRESSES = [
  '93.184.216.34',
  '1.1.1.1',
  '8.8.8.8',
] as const;

export const IPV6_DENIED_ADDRESSES = [
  'ff02::1',
  '::1',
  '::',
  'fe80::1',
  'fd00::1',
  'fc00::1',
  '2001:db8::1',
  '64:ff9b::a00:7',
  '64:ff9b:1::1',
  '::a00:7',
  '2001:0::a00:7',
  '2002:a00:7::1',
  '2001:2::9',
  '2001:3::9',
  '2001:10::1',
  '2001:20::1',
  '3ffe::1',
  '100::1',
  '2001:4:112::9',
  '2001:1::1',
  '2001:4::1',
  '3fff::1',
  '3fff:fff::1',
] as const;

export const IPV4_MAPPED_DENIED_ADDRESSES = [
  '::ffff:10.0.0.7',
  '::ffff:93.184.216.34',
] as const;

export const ZONED_IPV6_DENIED_ADDRESSES = ['fe80::1%eth0'] as const;

export const IPV6_ALLOWED_ADDRESSES = [
  '2606:2800:220:1:248:1893:25c8:1946',
  '2620:fe::fe',
] as const;

function entries(
  allowed: boolean,
  addresses: readonly string[],
): readonly AddressCorpusEntry[] {
  return addresses.map((address) => ({ address, allowed }));
}

export const ADDRESS_CORPUS: readonly AddressCorpusEntry[] = [
  ...entries(false, IPV4_DENIED_ADDRESSES),
  ...entries(true, IPV4_ALLOWED_ADDRESSES),
  ...entries(false, IPV6_DENIED_ADDRESSES),
  ...entries(false, IPV4_MAPPED_DENIED_ADDRESSES),
  ...entries(false, ZONED_IPV6_DENIED_ADDRESSES),
  ...entries(true, IPV6_ALLOWED_ADDRESSES),
];
