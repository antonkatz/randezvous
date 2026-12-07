/** A relayed message may cross this many receipt hops at most. */
export const MAX_RELAY_HOPS = 8;
/** Keep at most this many distinct observed paths per being. */
export const MAX_OBSERVED_RELAY_PATHS = 8;
/** Paths are useful while presence and game traffic still make them fresh. */
export const RELAY_TRACE_TTL_MS = 10 * 60_000;
