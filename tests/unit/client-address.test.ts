import { describe, expect, it } from 'vitest';
import { clientAddressKey, normalizeClientAddress } from '../../server/client-address';

describe('client address admission keys', () => {
  it('keys IPv4 by address', () => {
    expect(normalizeClientAddress('203.0.113.7')).toEqual({
      family: 'ipv4',
      key: 'v4:203.0.113.7',
    });
  });

  it('normalizes IPv4-mapped IPv6 to IPv4', () => {
    expect(normalizeClientAddress('::ffff:203.0.113.7')).toEqual({
      family: 'ipv4',
      key: 'v4:203.0.113.7',
    });
    expect(normalizeClientAddress('::ffff:cb00:7107')).toEqual({
      family: 'ipv4',
      key: 'v4:203.0.113.7',
    });
  });

  it('keys IPv6 by /64 and groups privacy addresses', () => {
    expect(normalizeClientAddress('2001:db8:abcd:12::1')).toEqual({
      family: 'ipv6',
      key: 'v6:2001:db8:abcd:12/64',
    });
    expect(normalizeClientAddress('2001:db8:abcd:12:ffff:ffff:ffff:ffff')).toEqual({
      family: 'ipv6',
      key: 'v6:2001:db8:abcd:12/64',
    });
    expect(normalizeClientAddress('2001:0db8:ABCD:0012::1')).toEqual({
      family: 'ipv6',
      key: 'v6:2001:db8:abcd:12/64',
    });
    expect(normalizeClientAddress('2001:db8:abcd:13::1')?.key).not.toBe(
      normalizeClientAddress('2001:db8:abcd:12::1')?.key,
    );
  });

  it('strips brackets and zone identifiers', () => {
    expect(normalizeClientAddress('[2001:db8::1]')).toEqual({
      family: 'ipv6',
      key: 'v6:2001:db8:0:0/64',
    });
    expect(normalizeClientAddress('fe80::1%eth0')).toEqual({
      family: 'ipv6',
      key: 'v6:fe80:0:0:0/64',
    });
  });

  it('ignores malformed addresses', () => {
    expect(normalizeClientAddress('')).toBeNull();
    expect(normalizeClientAddress('not-an-address')).toBeNull();
    expect(normalizeClientAddress('2001:db8::1::2')).toBeNull();
    expect(normalizeClientAddress('999.1.1.1')).toBeNull();
  });

  it('uses X-Forwarded-For only when the proxy is trusted', () => {
    expect(clientAddressKey('127.0.0.1', '203.0.113.9, 10.0.0.1', false)).toEqual({
      family: 'ipv4',
      key: 'v4:127.0.0.1',
    });
    expect(clientAddressKey('127.0.0.1', '203.0.113.9', true)).toEqual({
      family: 'ipv4',
      key: 'v4:203.0.113.9',
    });
    expect(clientAddressKey('127.0.0.1', 'garbage', true)).toEqual({
      family: 'ipv4',
      key: 'v4:127.0.0.1',
    });
    expect(clientAddressKey(undefined, undefined, true)).toBeNull();
  });

  it('trusts only the entry the proxy itself appended', () => {
    // A client can send its own X-Forwarded-For; an appending proxy adds the
    // real peer address last.
    expect(clientAddressKey('127.0.0.1', '198.51.100.1, 203.0.113.9', true)).toEqual({
      family: 'ipv4',
      key: 'v4:203.0.113.9',
    });
    expect(clientAddressKey('127.0.0.1', ['198.51.100.1', '203.0.113.9'], true)).toEqual({
      family: 'ipv4',
      key: 'v4:203.0.113.9',
    });
    expect(clientAddressKey('127.0.0.1', '203.0.113.9, ', true)).toEqual({
      family: 'ipv4',
      key: 'v4:203.0.113.9',
    });
  });
});
