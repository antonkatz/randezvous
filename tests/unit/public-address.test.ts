import { describe, expect, it, vi } from 'vitest';
import {
  addressFamily,
  lookupPublicAddresses,
  parseAddressResponse,
  PUBLIC_ADDRESS_ENDPOINTS,
} from '../../src/internet/public-address';

function trace(ip: string): Response {
  return new Response(`fl=abc\nh=1.1.1.1\nip=${ip}\nts=1\n`, { status: 200 });
}

describe('public address lookup', () => {
  it('classifies IPv4 and IPv6 addresses', () => {
    expect(addressFamily('203.0.113.7')).toBe('IPv4');
    expect(addressFamily('2001:db8::7')).toBe('IPv6');
    expect(addressFamily('not-an-address')).toBeNull();
  });

  it('parses a plain or traced address of the expected family', () => {
    expect(parseAddressResponse('203.0.113.7\n', 'v4')).toBe('203.0.113.7');
    expect(parseAddressResponse('2001:db8::7\n', 'v6')).toBe('2001:db8::7');
    expect(parseAddressResponse(traceText('203.0.113.7'), 'v4')).toBe('203.0.113.7');
    expect(parseAddressResponse(traceText('2001:db8::7'), 'v6')).toBe('2001:db8::7');
    expect(parseAddressResponse('2001:db8::7', 'v4')).toBeNull();
    expect(parseAddressResponse('203.0.113.7', 'v6')).toBeNull();
    expect(parseAddressResponse('<html>captive portal</html>', 'v4')).toBeNull();
  });

  it('queries each family independently and keeps the working one', async () => {
    const fetcher = vi.fn(async (url: string) =>
      url === PUBLIC_ADDRESS_ENDPOINTS.v4 ? trace('203.0.113.7') : Promise.reject(new Error('no IPv6')),
    );

    await expect(lookupPublicAddresses(fetcher)).resolves.toEqual({
      v4: '203.0.113.7',
      v6: null,
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls.map(([url]) => url).sort()).toEqual(
      [PUBLIC_ADDRESS_ENDPOINTS.v4, PUBLIC_ADDRESS_ENDPOINTS.v6].sort(),
    );
  });

  it('returns null for a family when the trace is malformed or not ok', async () => {
    const fetcher = vi.fn(async (url: string) =>
      url === PUBLIC_ADDRESS_ENDPOINTS.v4
        ? new Response('ip=999.1.1.1', { status: 200 })
        : new Response('ip=2001:db8::7', { status: 503 }),
    );

    await expect(lookupPublicAddresses(fetcher)).resolves.toEqual({ v4: null, v6: null });
  });
});

function traceText(ip: string): string {
  return `fl=abc\nh=1.1.1.1\nip=${ip}\nts=1\n`;
}
