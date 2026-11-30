export interface RelayDayCount {
  day: string;
  count: number;
}

export interface RelayStats {
  total: number;
  days: RelayDayCount[];
}

export interface SeedRelayStats extends RelayStats {
  today: number;
  startedAt: number;
  observedAt: number;
}

export interface RelaySeenEntry {
  id: string;
  expiresAt: number;
}

export interface RelayCounterState {
  total: number;
  days: Record<string, number>;
  seen: RelaySeenEntry[];
}

/** Keep a malicious flood from growing the local dedup set without bound. */
export const MAX_TRACKED_RELAY_MESSAGES = 10_000;
/** Bound the persisted dedup set as well as the in-memory one. */
export const MAX_STORED_RELAY_SEEN = MAX_TRACKED_RELAY_MESSAGES;
/** A process would have to relay for over eleven years to fill this. */
export const MAX_RELAY_STATS_DAYS = 4_096;
/** Largest timestamp an ECMAScript Date can format. */
export const MAX_RELAY_TIMESTAMP_MS = 8_640_000_000_000_000;
/** Tolerate a seed whose clock is slightly ahead, but not arbitrary futures. */
export const MAX_RELAY_STATS_FUTURE_MS = 5 * 60_000;

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/u;

/**
 * Counts distinct signed envelopes a peer forwarded to at least one other peer.
 * The mesh calls record() for every relay attempt; this class keeps the
 * first-success count and the short-lived digest set that prevents a replay or
 * a page reload from counting the same message twice.
 */
export class RelayCounter {
  private total = 0;
  private readonly days = new Map<string, number>();
  private readonly seen = new Map<string, number>();

  constructor(state?: Partial<RelayCounterState>) {
    if (state) this.load(state);
  }

  get size(): number {
    return this.total;
  }

  record(id: string, at: number, expiresAt: number): boolean {
    if (!id || !Number.isFinite(at) || !Number.isFinite(expiresAt) || expiresAt <= at) {
      return false;
    }
    const prior = this.seen.get(id);
    if (prior && prior > at) return false;
    this.pruneSeen(at);
    if (this.seen.size >= MAX_TRACKED_RELAY_MESSAGES) {
      this.evictSoonestExpiry();
    }
    this.seen.set(id, expiresAt);
    this.total = Math.min(Number.MAX_SAFE_INTEGER, this.total + 1);
    const day = relayDayKey(at);
    this.days.set(day, Math.min(Number.MAX_SAFE_INTEGER, (this.days.get(day) ?? 0) + 1));
    this.pruneDays(day);
    return true;
  }

  has(id: string, now = Date.now()): boolean {
    const expiresAt = this.seen.get(id);
    return Boolean(expiresAt && expiresAt > now);
  }

  today(now = Date.now()): number {
    return this.days.get(relayDayKey(now)) ?? 0;
  }

  snapshot(now = Date.now()): RelayStats {
    this.pruneSeen(now);
    return {
      total: this.total,
      days: [...this.days.entries()]
        .filter(([, count]) => count > 0)
        .sort(([left], [right]) => right.localeCompare(left))
        .map(([day, count]) => ({ day, count })),
    };
  }

  exportState(now = Date.now()): RelayCounterState {
    this.pruneSeen(now);
    return {
      total: this.total,
      days: Object.fromEntries(
        [...this.days.entries()]
          .filter(([, count]) => count > 0)
          .sort(([left], [right]) => left.localeCompare(right)),
      ),
      seen: [...this.seen.entries()].map(([id, expiresAt]) => ({ id, expiresAt })),
    };
  }

  exportTotals(): { total: number; days: Record<string, number> } {
    return {
      total: this.total,
      days: Object.fromEntries(
        [...this.days.entries()]
          .filter(([, count]) => count > 0)
          .sort(([left], [right]) => left.localeCompare(right)),
      ),
    };
  }

  prune(now = Date.now()): void {
    this.pruneSeen(now);
  }

  private load(state: Partial<RelayCounterState>): void {
    const total = asCount(state.total);
    if (total !== null) this.total = total;
    if (state.days && typeof state.days === 'object') {
      for (const [day, value] of Object.entries(state.days)) {
        const count = asCount(value);
        if (!isDayKey(day) || count === null || count === 0) continue;
        this.days.set(day, count);
      }
    }
    if (Array.isArray(state.seen)) {
      const now = Date.now();
      for (const entry of state.seen) {
        if (!entry || typeof entry !== 'object') continue;
        const { id, expiresAt } = entry as { id?: unknown; expiresAt?: unknown };
        if (typeof id !== 'string' || !id || typeof expiresAt !== 'number') continue;
        if (!Number.isFinite(expiresAt) || expiresAt <= now) continue;
        if (this.seen.size >= MAX_TRACKED_RELAY_MESSAGES) break;
        this.seen.set(id, expiresAt);
      }
    }
    this.pruneDays();
  }

  private pruneSeen(now: number): void {
    for (const [id, expiresAt] of this.seen) {
      if (expiresAt <= now) this.seen.delete(id);
    }
  }

  private evictSoonestExpiry(): void {
    let oldestId: string | null = null;
    let oldestExpiry = Number.POSITIVE_INFINITY;
    for (const [id, expiresAt] of this.seen) {
      if (expiresAt < oldestExpiry) {
        oldestExpiry = expiresAt;
        oldestId = id;
      }
    }
    if (oldestId) this.seen.delete(oldestId);
  }

  private pruneDays(keep?: string): void {
    if (this.days.size <= MAX_RELAY_STATS_DAYS) return;
    const days = [...this.days.keys()]
      .filter((day) => day !== keep)
      .sort()
      .slice(0, this.days.size - MAX_RELAY_STATS_DAYS);
    for (const day of days) this.days.delete(day);
  }
}

/**
 * Select the bounded, still-valid persisted dedup digests. Keeping the
 * longest-lived entries maximises replay protection while guaranteeing that a
 * hostile relay stream cannot grow IndexedDB without bound.
 */
export function selectRelaySeenEntries(
  entries: readonly RelaySeenEntry[],
  now = Date.now(),
  limit = MAX_STORED_RELAY_SEEN,
): { keep: RelaySeenEntry[]; remove: RelaySeenEntry[] } {
  const valid = entries.filter(
    (entry): entry is RelaySeenEntry =>
      Boolean(entry) &&
      typeof entry.id === 'string' &&
      entry.id.length > 0 &&
      typeof entry.expiresAt === 'number' &&
      Number.isFinite(entry.expiresAt) &&
      entry.expiresAt > now,
  );
  valid.sort((left, right) => right.expiresAt - left.expiresAt);
  const keep = valid.slice(0, Math.max(0, limit));
  const keepIds = new Set(keep.map((entry) => entry.id));
  const remove = entries.filter((entry) => !keepIds.has(entry.id));
  return { keep, remove };
}

/** A browser-local date key. The seed uses its own local calendar the same way. */
export function relayDayKey(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;
}

export function previousRelayDayKey(at: number): string {
  const date = new Date(at);
  date.setDate(date.getDate() - 1);
  return relayDayKey(date.getTime());
}

export function parseSeedRelayStats(
  value: unknown,
  now = Date.now(),
): SeedRelayStats | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as {
    total?: unknown;
    today?: unknown;
    days?: unknown;
    startedAt?: unknown;
    observedAt?: unknown;
  };
  const total = asCount(record.total);
  const today = asCount(record.today);
  const startedAt = asTimestamp(record.startedAt);
  const observedAt = asTimestamp(record.observedAt);
  if (total === null || today === null || startedAt === null || observedAt === null) {
    return null;
  }
  if (observedAt < startedAt || observedAt > now + MAX_RELAY_STATS_FUTURE_MS) return null;
  if (!Array.isArray(record.days)) return null;
  if (record.days.length > MAX_RELAY_STATS_DAYS) return null;
  const days: RelayDayCount[] = [];
  const seen = new Set<string>();
  for (const item of record.days) {
    if (!item || typeof item !== 'object') return null;
    const entry = item as { day?: unknown; count?: unknown };
    if (typeof entry.day !== 'string' || !isDayKey(entry.day)) return null;
    const count = asCount(entry.count);
    if (count === null || seen.has(entry.day)) return null;
    seen.add(entry.day);
    days.push({ day: entry.day, count });
  }
  days.sort((left, right) => right.day.localeCompare(left.day));
  return { total, today, days, startedAt, observedAt };
}

export function isDayKey(value: string): boolean {
  if (!DAY_KEY.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(year, month - 1, day);
  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
  );
}

function asCount(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null;
  return value;
}

function asTimestamp(value: unknown): number | null {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > MAX_RELAY_TIMESTAMP_MS
  ) {
    return null;
  }
  return value;
}
