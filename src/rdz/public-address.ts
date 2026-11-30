/**
 * On-demand public address lookup.
 *
 * The browser's own seed connection only proves the address family that the
 * connection happened to use, and mDNS hides local host candidates. To show
 * both families we ask a dual-stack HTTPS echo service once over each family.
 * Nothing here runs automatically and nothing is persisted.
 */
const LOOKUP_TIMEOUT_MS = 6_000;

export const PUBLIC_ADDRESS_ENDPOINTS = {
  v4: 'https://ipv4.icanhazip.com',
  v6: 'https://ipv6.icanhazip.com',
} as const;

export interface PublicAddresses {
  v4: string | null;
  v6: string | null;
}

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export function addressFamily(value: string): 'IPv4' | 'IPv6' | null {
  const address = value.trim();
  if (!address) return null;
  if (isIpv4(address)) return 'IPv4';
  if (isIpv6(address)) return 'IPv6';
  return null;
}

export function parseAddressResponse(body: string, family: 'v4' | 'v6'): string | null {
  const traced = /^ip=(.+)$/m.exec(body)?.[1]?.trim();
  const candidate = traced ?? body.trim();
  const address = candidate.split(/\s+/u)[0] ?? '';
  return addressFamily(address) === (family === 'v4' ? 'IPv4' : 'IPv6') ? address : null;
}

export async function lookupPublicAddresses(
  fetcher: Fetcher = (input, init) => fetch(input, init),
): Promise<PublicAddresses> {
  const [v4, v6] = await Promise.all([
    lookupFamily('v4', fetcher),
    lookupFamily('v6', fetcher),
  ]);
  return { v4, v6 };
}

async function lookupFamily(family: 'v4' | 'v6', fetcher: Fetcher): Promise<string | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
  try {
    const response = await fetcher(PUBLIC_ADDRESS_ENDPOINTS[family], {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    if (!response.ok) return null;
    return parseAddressResponse(await response.text(), family);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function isIpv4(value: string): boolean {
  const parts = value.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^(?:0|[1-9]\d{0,2})$/u.test(part)) return false;
    return Number(part) <= 255;
  });
}

function isIpv6(value: string): boolean {
  if (!value.includes(':') || !/^[0-9a-f:.]+$/iu.test(value)) return false;
  try {
    // The URL parser applies the browser's own IPv6 syntax rules, including
    // compressed groups, without accepting extra text.
    const parsed = new URL(`http://[${value}]/`);
    return parsed.hostname.startsWith('[');
  } catch {
    return false;
  }
}
