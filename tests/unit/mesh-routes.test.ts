import { describe, expect, it } from 'vitest';
import { addressFamily, peerRouteFromStats } from '../../src/internet/mesh';

describe('peer address families', () => {
  it('recognizes IPv4, IPv6, and mapped addresses', () => {
    expect(addressFamily('192.168.2.10')).toBe('ipv4');
    expect(addressFamily('2001:db8::1')).toBe('ipv6');
    expect(addressFamily('fe80::1%wlan0')).toBe('ipv6');
    expect(addressFamily('::ffff:192.168.2.10')).toBe('ipv4');
    expect(addressFamily('0.0.0.0')).toBeNull();
    expect(addressFamily('::')).toBeNull();
    expect(addressFamily('peer.local')).toBeNull();
    expect(addressFamily('')).toBeNull();
    expect(addressFamily(undefined)).toBeNull();
  });
});

describe('selected peer routes', () => {
  it('reads the selected IPv4 pair without exposing addresses', () => {
    const route = peerRouteFromStats([
      { id: 'transport', type: 'transport', selectedCandidatePairId: 'pair' },
      {
        id: 'pair',
        type: 'candidate-pair',
        state: 'succeeded',
        localCandidateId: 'local',
        remoteCandidateId: 'remote',
      },
      {
        id: 'local',
        type: 'local-candidate',
        address: '4cebf2fb-1201-4a1a-9beb-34b38600e94b.local',
        candidateType: 'host',
        protocol: 'udp',
      },
      {
        id: 'remote',
        type: 'remote-candidate',
        address: '192.168.2.10',
        candidateType: 'host',
        protocol: 'udp',
      },
    ]);
    expect(route).toEqual({ family: 'ipv4', hiddenByMdns: false });
    expect(JSON.stringify(route)).not.toContain('192.168.2.10');
  });

  it('reads an IPv6 remote candidate', () => {
    const route = peerRouteFromStats([
      {
        id: 'pair',
        type: 'candidate-pair',
        selected: true,
        localCandidateId: 'local',
        remoteCandidateId: 'remote',
      },
      { id: 'local', type: 'local-candidate', address: 'local.local' },
      {
        id: 'remote',
        type: 'remote-candidate',
        address: '2001:db8::2',
        candidateType: 'srflx',
        protocol: 'udp',
      },
    ]);
    expect(route).toMatchObject({ family: 'ipv6' });
  });

  it('marks an mDNS-only pair as hidden', () => {
    const route = peerRouteFromStats([
      {
        id: 'pair',
        type: 'candidate-pair',
        selected: true,
        localCandidateId: 'local',
        remoteCandidateId: 'remote',
      },
      { id: 'local', type: 'local-candidate', address: 'a.local' },
      { id: 'remote', type: 'remote-candidate', address: 'b.local' },
    ]);
    expect(route).toMatchObject({ family: null, hiddenByMdns: true });
  });

  it('falls back to the succeeded pair when no pair is marked selected', () => {
    const route = peerRouteFromStats([
      { id: 'failed', type: 'candidate-pair', state: 'failed' },
      {
        id: 'ok',
        type: 'candidate-pair',
        state: 'succeeded',
        localCandidateId: 'local',
        remoteCandidateId: 'remote',
      },
      { id: 'local', type: 'local-candidate', address: '10.0.0.2' },
      { id: 'remote', type: 'remote-candidate', address: '10.0.0.3' },
    ]);
    expect(route?.family).toBe('ipv4');
  });

  it('returns null without a selected or succeeded pair', () => {
    expect(
      peerRouteFromStats([
        { id: 'pair', type: 'candidate-pair', state: 'in-progress' },
        { id: 'local', type: 'local-candidate', address: '10.0.0.2' },
      ]),
    ).toBeNull();
  });
});
