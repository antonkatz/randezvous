import { describe, expect, it } from 'vitest';
import {
  MAX_RELAY_STATS_FUTURE_MS,
  MAX_RELAY_TIMESTAMP_MS,
  parseSeedRelayStats,
  RelayCounter,
  relayDayKey,
  selectRelaySeenEntries,
} from '../../src/internet/relay-stats';

function at(year: number, month: number, day: number, hour = 12): number {
  return new Date(year, month - 1, day, hour, 0, 0, 0).getTime();
}

describe('relay counter', () => {
  it('counts each distinct message once and aggregates by local day', () => {
    const counter = new RelayCounter();
    const first = at(2026, 1, 2);
    const second = at(2026, 1, 3);

    expect(counter.record('message-a', first, first + 60_000)).toBe(true);
    expect(counter.record('message-a', first + 1_000, first + 60_000)).toBe(false);
    expect(counter.record('message-b', first + 2_000, first + 60_000)).toBe(true);
    expect(counter.record('message-c', second, second + 60_000)).toBe(true);

    expect(counter.snapshot(second + 1_000)).toEqual({
      total: 3,
      days: [
        { day: relayDayKey(second), count: 1 },
        { day: relayDayKey(first), count: 2 },
      ],
    });
    expect(counter.today(second)).toBe(1);
  });

  it('restores totals and short-lived deduplication state', () => {
    const now = Date.now();
    const first = new RelayCounter();
    expect(first.record('kept', now, now + 60_000)).toBe(true);
    expect(first.record('expired', now, now + 1)).toBe(true);

    const restored = new RelayCounter(first.exportState(now));
    expect(restored.size).toBe(2);
    expect(restored.record('kept', now + 1_000, now + 60_000)).toBe(false);
    expect(restored.record('expired', now + 1_000, now + 60_000)).toBe(true);
    expect(restored.record('new', now + 2_000, now + 60_000)).toBe(true);
    expect(restored.size).toBe(4);
  });

  it('rejects relays whose validity has already ended', () => {
    const counter = new RelayCounter();
    expect(counter.record('stale', 1_000, 1_000)).toBe(false);
    expect(counter.record('', 1_000, 2_000)).toBe(false);
    expect(counter.size).toBe(0);
  });
});

describe('seed relay stats', () => {
  it('accepts a bounded snapshot with canonical days', () => {
    const now = Date.now();
    expect(
      parseSeedRelayStats({
        total: 4,
        today: 1,
        days: [
          { day: '2026-11-28', count: 3 },
          { day: '2026-11-29', count: 1 },
        ],
        startedAt: now - 10_000,
        observedAt: now,
      }),
    ).toEqual({
      total: 4,
      today: 1,
      days: [
        { day: '2026-11-29', count: 1 },
        { day: '2026-11-28', count: 3 },
      ],
      startedAt: now - 10_000,
      observedAt: now,
    });
  });

  it('rejects malformed, duplicated, or impossible snapshots', () => {
    const now = Date.now();
    const base = {
      total: 1,
      today: 1,
      days: [{ day: '2026-11-29', count: 1 }],
      startedAt: now - 1_000,
      observedAt: now,
    };
    expect(parseSeedRelayStats({ ...base, total: -1 })).toBeNull();
    expect(parseSeedRelayStats({ ...base, days: [{ day: '2026-02-30', count: 1 }] })).toBeNull();
    expect(
      parseSeedRelayStats({
        ...base,
        days: [
          { day: '2026-11-29', count: 1 },
          { day: '2026-11-29', count: 2 },
        ],
      }),
    ).toBeNull();
    expect(parseSeedRelayStats({ ...base, observedAt: base.startedAt - 1 })).toBeNull();
    expect(parseSeedRelayStats({ ...base, today: '1' })).toBeNull();
    expect(parseSeedRelayStats(null)).toBeNull();
  });

  it('rejects timestamps that cannot be formatted or are too far in the future', () => {
    const now = Date.now();
    const base = {
      total: 1,
      today: 1,
      days: [{ day: '2026-11-29', count: 1 }],
      startedAt: now - 1_000,
      observedAt: now,
    };
    expect(
      parseSeedRelayStats({ ...base, observedAt: MAX_RELAY_TIMESTAMP_MS + 1 }, now),
    ).toBeNull();
    expect(
      parseSeedRelayStats(
        { ...base, observedAt: now + MAX_RELAY_STATS_FUTURE_MS + 1 },
        now,
      ),
    ).toBeNull();
    expect(
      parseSeedRelayStats(
        { ...base, observedAt: now + MAX_RELAY_STATS_FUTURE_MS },
        now,
      ),
    ).not.toBeNull();
  });
});

describe('persisted relay digests', () => {
  it('drops invalid and expired entries and keeps the longest-lived within the cap', () => {
    const now = 1_000;
    const entries = [
      { id: 'expired', expiresAt: now },
      { id: 'invalid', expiresAt: Number.NaN },
      { id: 'short', expiresAt: now + 10 },
      { id: 'long', expiresAt: now + 100 },
      { id: 'medium', expiresAt: now + 50 },
    ];
    const { keep, remove } = selectRelaySeenEntries(entries, now, 2);
    expect(keep).toEqual([
      { id: 'long', expiresAt: now + 100 },
      { id: 'medium', expiresAt: now + 50 },
    ]);
    expect(remove.map((entry) => entry.id)).toEqual([
      'expired',
      'invalid',
      'short',
    ]);
  });
});
