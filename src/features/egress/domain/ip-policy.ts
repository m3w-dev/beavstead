import { EgressError } from './errors.ts';

type IPv4Octets = readonly [number, number, number, number];

const HEX_GROUP_PATTERN = /^[0-9a-f]{1,4}$/i;
const DECIMAL_OCTET_PATTERN = /^(?:0|[1-9][0-9]{0,2})$/;

function parseIPv4(address: string): IPv4Octets | null {
  const parts = address.split('.');
  if (parts.length !== 4) {
    return null;
  }

  const octets: number[] = [];
  for (const part of parts) {
    if (!DECIMAL_OCTET_PATTERN.test(part)) {
      return null;
    }
    const value = Number(part);
    if (value > 255) {
      return null;
    }
    octets.push(value);
  }

  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!];
}

function parseIPv6Side(
  raw: string,
  allowIPv4Suffix: boolean,
): number[] | null {
  if (raw === '') {
    return [];
  }

  const tokens = raw.split(':');
  const groups: number[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined || token === '') {
      return null;
    }

    const isLast = index === tokens.length - 1;
    if (allowIPv4Suffix && isLast && token.includes('.')) {
      const ipv4 = parseIPv4(token);
      if (ipv4 === null) {
        return null;
      }
      const [a, b, c, d] = ipv4;
      groups.push((a << 8) | b, (c << 8) | d);
      continue;
    }

    if (!HEX_GROUP_PATTERN.test(token)) {
      return null;
    }
    groups.push(Number.parseInt(token, 16));
  }
  return groups;
}

function parseIPv6(address: string): readonly number[] | null {
  if (address.length === 0) {
    return null;
  }

  const compressionParts = address.split('::');
  if (compressionParts.length > 2) {
    return null;
  }
  const hasCompression = compressionParts.length === 2;
  const leftRaw = compressionParts[0] ?? '';
  const rightRaw = hasCompression ? (compressionParts[1] ?? '') : '';

  const left = parseIPv6Side(leftRaw, !hasCompression);
  if (left === null) {
    return null;
  }
  const right = parseIPv6Side(rightRaw, hasCompression);
  if (right === null) {
    return null;
  }

  if (!hasCompression) {
    return left.length === 8 ? left : null;
  }

  const specified = left.length + right.length;
  if (specified >= 8) {
    return null;
  }
  const zeros = new Array<number>(8 - specified).fill(0);
  return [...left, ...zeros, ...right];
}

function isAllowedIPv4(octets: IPv4Octets): boolean {
  const [a, b, c] = octets;

  if (a === 0 || a === 10 || a === 127 || a >= 224) {
    return false;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return false;
  }
  if (a === 169 && b === 254) {
    return false;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return false;
  }
  if (a === 192 && b === 168) {
    return false;
  }
  if (a === 192 && b === 0 && c === 0) {
    return false;
  }
  if (a === 192 && b === 0 && c === 2) {
    return false;
  }
  if (a === 198 && (b === 18 || b === 19)) {
    return false;
  }
  if (a === 198 && b === 51 && c === 100) {
    return false;
  }
  if (a === 203 && b === 0 && c === 113) {
    return false;
  }
  return true;
}

function isAllowedIPv6(groups: readonly number[]): boolean {
  const g0 = groups[0]!;
  const g1 = groups[1]!;
  const g2 = groups[2]!;

  // ::ffff:0:0/96 is always denied, even for mapped public IPv4 addresses.
  if (
    g0 === 0 &&
    g1 === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    return false;
  }

  // Only global unicast (2000::/3) is eligible.
  if ((g0 & 0xe000) !== 0x2000) {
    return false;
  }

  if (g0 === 0x2001) {
    if (g1 === 0x0000 || g1 === 0x0002 || g1 === 0x0003) {
      return false;
    }
    if (g1 >= 0x0010 && g1 <= 0x001f) {
      return false;
    }
    if (g1 >= 0x0020 && g1 <= 0x002f) {
      return false;
    }
    if (g1 === 0x0004 && g2 === 0x0112) {
      return false;
    }
    if (g1 === 0x0db8) {
      return false;
    }
  }
  if (g0 === 0x2002) {
    return false;
  }
  if (g0 === 0x3ffe) {
    return false;
  }
  if (g0 === 0x0100) {
    return false;
  }
  if (g0 === 0x0064 && g1 === 0xff9b) {
    return false;
  }
  return true;
}

/** Whether `address` is an allowed public egress destination. */
export function isAllowedEgressAddress(address: string): boolean {
  if (typeof address !== 'string' || address.length === 0) {
    return false;
  }

  let candidate = address;
  const zoneIndex = address.indexOf('%');
  if (zoneIndex !== -1) {
    candidate = address.slice(0, zoneIndex);
    if (!candidate.includes(':')) {
      return false;
    }
  }

  if (candidate.includes(':')) {
    const groups = parseIPv6(candidate);
    return groups !== null && isAllowedIPv6(groups);
  }

  const octets = parseIPv4(candidate);
  return octets !== null && isAllowedIPv4(octets);
}

/** Throws {@link EgressError} `ADDRESS_DENIED` when `address` is not allowed. */
export function assertAllowedEgressAddress(address: string): void {
  if (!isAllowedEgressAddress(address)) {
    throw new EgressError('ADDRESS_DENIED', 'Egress address is not allowed.');
  }
}
