import { sortedRoster } from './protocol';
import type { RosterClaim } from './protocol';

export interface ClaimLivenessState {
  receivedAt: number;
  firstReceivedAt: number;
}

/**
 * Beings whose claims arrived after this client joined the room, are recent
 * enough, and have continued for at least one heartbeat. The heartbeat guard
 * rejects a seed cache replay, which delivers a departed peer's old claims all
 * at once.
 */
export function relayLivePeers(
  claims: ReadonlyMap<string, ClaimLivenessState>,
  now: number,
  joinedAt: number,
  liveForMs: number,
  heartbeatMs: number,
): string[] {
  const live: string[] = [];
  for (const [id, state] of claims) {
    if (state.receivedAt < joinedAt) continue;
    if (now - state.receivedAt > liveForMs) continue;
    if (state.receivedAt - state.firstReceivedAt < heartbeatMs) continue;
    live.push(id);
  }
  return live;
}

/**
 * The largest set containing self where every member's latest roster claim
 * includes every other member. Unconfirmed peers are outside the set and wait.
 */
export function confirmedRoster(
  selfId: string,
  selfPlayers: readonly string[],
  liveIds: readonly string[],
  claims: ReadonlyMap<string, RosterClaim>,
): string[] {
  const universe = sortedRoster([selfId, ...liveIds.filter((id) => claims.has(id))]);
  if (universe.length > 16) return [selfId];
  const includesSelf = universe.indexOf(selfId);
  if (includesSelf < 0) return [];
  const claimsFor = (id: string): ReadonlySet<string> => {
    if (id === selfId) return new Set(selfPlayers);
    return new Set(claims.get(id)?.players ?? []);
  };
  const sets = universe.map((id) => claimsFor(id));

  let best: string[] = [];
  const total = 1 << universe.length;
  for (let mask = 1; mask < total; mask += 1) {
    if ((mask & (1 << includesSelf)) === 0) continue;
    const candidate: string[] = [];
    for (let index = 0; index < universe.length; index += 1) {
      if (mask & (1 << index)) candidate.push(universe[index]!);
    }
    if (candidate.length < best.length) continue;
    if (candidate.length === best.length && compareRoster(candidate, best) >= 0) continue;
    let mutual = true;
    for (let index = 0; index < universe.length && mutual; index += 1) {
      if ((mask & (1 << index)) === 0) continue;
      const set = sets[index]!;
      for (const member of candidate) {
        if (!set.has(member)) {
          mutual = false;
          break;
        }
      }
    }
    if (mutual) best = candidate;
  }
  return best.length > 0 ? best : [];
}

function compareRoster(left: readonly string[], right: readonly string[]): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const leftId = left[index]!;
    const rightId = right[index]!;
    if (leftId < rightId) return -1;
    if (leftId > rightId) return 1;
  }
  return left.length - right.length;
}

/**
 * Keep recently-lost game participants in the effective game roster for a
 * grace window. A bad connection can otherwise read as an exit before the
 * player has a chance to reconnect. The grace never fills more seats than the
 * room allows and never adds a being that was not already in the game.
 */
export function gameRosterWithGrace(
  confirmed: readonly string[],
  participants: readonly string[],
  absentSince: ReadonlyMap<string, number>,
  now: number,
  graceMs: number,
  maxPlayers: number,
): string[] {
  const roster = new Set(confirmed);
  const gamePlayers = new Set(participants);
  const recent = [...absentSince]
    .filter(
      ([id, since]) =>
        gamePlayers.has(id) &&
        !roster.has(id) &&
        Math.max(0, now - since) < graceMs,
    )
    .sort((left, right) => left[1] - right[1] || left[0].localeCompare(right[0]));
  for (const [id] of recent) {
    if (roster.size >= maxPlayers) break;
    roster.add(id);
  }
  return sortedRoster([...roster]);
}

/**
 * Game IDs a confirmed room-mate reports as active. A live claim from outside
 * the confirmed set must never veto a start: it may be a stranded peer or a
 * stale final game that this client cannot reconcile with.
 */
export function confirmedGameIds(
  claims: Iterable<{ beingId: string; gameId: string | null }>,
  confirmed: readonly string[],
  selfId: string,
): string[] {
  const allowed = new Set(confirmed);
  const games = new Set<string>();
  for (const claim of claims) {
    if (claim.beingId === selfId || !allowed.has(claim.beingId) || claim.gameId === null) {
      continue;
    }
    games.add(claim.gameId);
  }
  return [...games];
}

export function rosterKey(players: readonly string[]): string {
  return sortedRoster(players).join(',');
}

export function rosterChanged(
  previous: readonly string[],
  next: readonly string[],
): boolean {
  return rosterKey(previous) !== rosterKey(next);
}

/** Largest mutually confirming set in a room, without requiring a local self. */
export function mutualRoster(claims: ReadonlyMap<string, RosterClaim>): string[] {
  const universe = sortedRoster([
    ...claims.keys(),
    ...[...claims.values()].flatMap((claim) => claim.players),
  ]);
  if (universe.length > 16) return [];
  let best: string[] = [];
  const total = 1 << universe.length;
  for (let mask = 1; mask < total; mask += 1) {
    const candidate: string[] = [];
    for (let index = 0; index < universe.length; index += 1) {
      if (mask & (1 << index)) candidate.push(universe[index]!);
    }
    if (candidate.length < best.length) continue;
    if (candidate.length === best.length && compareRoster(candidate, best) >= 0) continue;
    let mutual = true;
    for (const member of candidate) {
      const claim = claims.get(member);
      if (!claim) {
        mutual = false;
        break;
      }
      for (const other of candidate) {
        if (!claim.players.includes(other)) {
          mutual = false;
          break;
        }
      }
      if (!mutual) break;
    }
    if (mutual) best = candidate;
  }
  return best;
}
