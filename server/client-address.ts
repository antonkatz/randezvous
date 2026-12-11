import { isIPv4, isIPv6 } from 'node:net';

export interface ClientAddress {
  family: 'ipv4' | 'ipv6';
  /** IPv4 address, or the first 64 bits of an IPv6 address. */
  key: string;
}

/**
 * Normalize an address for admission limiting.
 *
 * IPv4 is keyed by address. IPv6 is keyed by /64 because a single host can
 * bind many /128 privacy addresses, while a /64 is the usual end-site
 * delegation. IPv4-mapped IPv6 addresses are normalized back to IPv4 so a
 * dual-stack listener does not count one client twice.
 */
export function normalizeClientAddress(value: string): ClientAddress | null {
  let address = value.trim();
  if (!address) return null;
  if (address.startsWith('[') && address.endsWith(']')) address = address.slice(1, -1);
  const zone = address.indexOf('%');
  if (zone >= 0) address = address.slice(0, zone);

  const mappedDotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/iu.exec(address);
  if (mappedDotted?.[1] && isIPv4(mappedDotted[1])) {
    return { family: 'ipv4', key: `v4:${mappedDotted[1]}` };
  }
  if (isIPv4(address)) return { family: 'ipv4', key: `v4:${address}` };
  if (!isIPv6(address)) return null;

  const groups = expandIpv6(address);
  if (!groups) return null;
  // ::ffff:7f00:1 is the same IPv4 client as ::ffff:127.0.0.1.
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const ipv4 = `${groups[6]! >> 8}.${groups[6]! & 0xff}.${groups[7]! >> 8}.${groups[7]! & 0xff}`;
    return { family: 'ipv4', key: `v4:${ipv4}` };
  }
  const prefix = groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(':');
  return { family: 'ipv6', key: `v6:${prefix}/64` };
}

/**
 * Use the forwarded address only when the deployment says the proxy is trusted.
 *
 * The rightmost `X-Forwarded-For` entry is the one the trusted proxy itself
 * wrote. Entries to its left come from the client and can be forged, so a
 * proxy that appends instead of replacing must not let a client pick its own
 * admission key.
 */
export function clientAddressKey(
  remoteAddress: string | undefined,
  forwardedFor: string | string[] | undefined,
  trustProxy: boolean,
): ClientAddress | null {
  if (trustProxy) {
    const forwarded = Array.isArray(forwardedFor) ? forwardedFor.join(',') : forwardedFor;
    const last = forwarded
      ?.split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
      .at(-1);
    if (last) {
      const parsed = normalizeClientAddress(last);
      if (parsed) return parsed;
    }
  }
  return remoteAddress ? normalizeClientAddress(remoteAddress) : null;
}

function expandIpv6(address: string): number[] | null {
  const doubleColon = address.indexOf('::');
  let left: string[];
  let right: string[];
  if (doubleColon >= 0) {
    if (address.indexOf('::', doubleColon + 2) >= 0) return null;
    const leftText = address.slice(0, doubleColon);
    const rightText = address.slice(doubleColon + 2);
    left = leftText ? leftText.split(':') : [];
    right = rightText ? rightText.split(':') : [];
  } else {
    left = address.split(':');
    right = [];
  }
  if (!left.every(isHextet) || !right.every(isHextet)) return null;
  const missing = 8 - left.length - right.length;
  if (doubleColon >= 0 ? missing < 1 : missing !== 0) return null;
  const parts = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (parts.length !== 8) return null;
  return parts.map((part) => Number.parseInt(part, 16));
}

function isHextet(value: string): boolean {
  return /^[0-9a-f]{1,4}$/iu.test(value);
}
