# RDZ — Security & Correctness Review Issues

Review date: 2026-11-28
Scope: full working tree on branch `fix/h1-m1-m2-m3`, ~7k lines of protocol/UI/server code. Legacy `archive/` excluded.

## Fix verification (H1, M1, M2, M3)

- `npm run typecheck` and `npm run build` — clean
- `npm test` — 77/77 unit tests pass
- `npx playwright test` — 27/27 e2e tests pass (24 existing + 3 hostile-input regressions)
- All 3 `tests/e2e/hostile.spec.ts` regressions **fail against the pre-fix build** and pass against the fix
- Original attack probes: malformed `GOING` rejected and not cached; +100-year `GOING` rejected by `isValidGoing`; injected `__proto__` invalidates the signature; mid-call disconnect now shows `The voice connection was lost.`

## Verification performed

- `npm run typecheck` — clean
- `npm test` — 56/56 unit tests pass
- `npx playwright test` (bundled Chromium) — 22/23 pass; the 1 failure is a Playwright trace-artifact `ENOENT` at teardown, not an app assertion
- 4 custom attack probes (kept in `/tmp/opencode/`, repo untouched): malicious werift peer through the real seed, raw-HTTP server probe, and a mid-call disconnect probe. **3 of 4 suspected vulnerabilities confirmed empirically.**

## What's solid

The core design is genuinely well-built:

- Non-extractable P-256 keys in IndexedDB; ECDSA P-256/SHA-256 signatures.
- Author↔public-key hash binding on every envelope; domain-separated seed challenge (`rdz-mesh-hello:`).
- Signed SDP authenticates mesh peers end-to-end; canonical-hash dedup + flood-once relay; bounded clock skew.
- Mutual verification gating with key pinning (`record.publicKey === human.publicKey`).
- Raster-only image allowlist enforced on both ends; 25 MiB cap both sides; no filename transmission; locally generated download names; blob URLs revoked on dismiss.
- Consent before any media bytes; bounded timeouts on every media state; ICE buffering for out-of-order arrival; SCTP buffer-aware chunking; ack flush before close.
- Escaped rendering almost everywhere (`escapeHtml`/`escapeAttr`/`CSS.escape`).
- Traffic view matches FR-21: metadata only, 250-event cap, session-only, never uploaded.

---

## 🔴 High severity

### H1. One signed message permanently bricks every browser that sees it — **FIXED in `fix/h1-m1-m2-m3`**

`verifyEnvelope` (`src/internet/crypto.ts:90-98`) validates `rendezvousId` only as `typeof string`. Rendering then calls `idToWords`/`idToEmoji` **unguarded** (`src/internet/ids.ts:27` throws on any non-11-byte ID) via:

- `uniqueWordDisplay` in `renderChannelCard` (`src/internet/app.ts:1409`)
- `filterChannels` (`src/internet/state.ts:146`)
- `renderChannel` (`src/internet/app.ts:1492`)

**Probe result:** a permissionless peer (fresh key, no verification needed) sends one `GOING` with `rendezvousId: 'not-a-valid-id'` through the seed:

- Victim page throws `Identifier must be 88 bits.` on **every render** — humans list freezes, toasts/modals/channel navigation all stop working (render dies before those regions patch).
- The seed **caches and replays it to every new visitor** (second victim bricked on arrival).
- The victim **persists it to IndexedDB** (`src/internet/app.ts:334-336`) — reload bricks it again with no network involved.
- The victim's mesh also relays it onward, so it propagates without the seed.

With `scheduledAt` far in the future (see M1), this is permanent until site data is cleared.

**Fix:**
- Validate `rendezvousId` (and `channelId`/`target`/`transferId`) in `verifyEnvelope`: decode must yield exactly 11 bytes, canonical base64url charset/length.
- Defense-in-depth: try/catch in the ID-display helpers (the traffic page already does this correctly — `trafficIdFull` etc.).
- The seed should reject malformed IDs too, so one peer can't poison shared infrastructure.

**Resolution:** `isCanonicalId` validates the 15-character/11-byte canonical form at the `verifyEnvelope` boundary for GOING rendezvous IDs and SIGNAL target/channel IDs. `isValidGoing` also checks it so poisoned IndexedDB rows are purged on startup. Display helpers (`uniqueWordDisplay`, `uniqueEmojiDisplay`, `filterChannels`, channel header, dock) now tolerate invalid IDs instead of throwing. Regressions in `tests/e2e/hostile.spec.ts` fail against the pre-fix build and pass against this branch.

### H2. Single unauthenticated request crashes the seed server — **FIXED**

`server/index.ts:450` and `server/index.ts:472`: `new URL(request.url, 'http://' + request.headers.host)` is unguarded. A malformed `Host` header throws `ERR_INVALID_URL` inside the request handler → uncaught exception → process exit.

**Probe result:** `GET / HTTP/1.1` + `Host: bad host` → server dead, exit code 1. One curl takes the seed down for everyone; same vector on the WebSocket upgrade path.

**Fix:** wrap URL parsing in try/catch in both handlers, respond 400 and destroy the socket.

**Resolution:** `parseRequestUrl` wraps URL construction in both handlers. A malformed request target or `Host` header now returns `400 Bad Request` and closes the HTTP connection; the upgrade handler destroys the socket. The process stays up and `/health` keeps answering. Regressions in `tests/unit/seed-http.test.ts` fail against the pre-fix build (the seed exits) and pass against the fix; `npm test` is 102/102 and `npm run build` is clean.

---

## 🟠 Medium severity

### M1. Unbounded cache growth via far-future `GOING` — **FIXED in `fix/h1-m1-m2-m3` (1-week horizon)**

`isValidGoing` (`src/internet/crypto.ts:158`) bounds `createdAt` but **not `scheduledAt`**. A `GOING` scheduled +100 years is valid, cached until `scheduledAt + 3min`, and replayed to every new peer. Neither the client cache (`src/internet/mesh.ts:82`) nor the seed cache (`server/index.ts:56`) has any size cap — `prune()` only removes expired entries.

**Probe result:** 150 far-future `GOING`s from one peer → seed `/health.cached` grew 5 → 157, no eviction. Memory DoS + replay amplification against shared infrastructure; on clients it also grows `announcements`/`seen` maps and the IDB `messages` store.

**Fix:** cap the scheduling horizon (e.g. `scheduledAt <= createdAt + 24h` — the UI's own `parseTime`/`nextOccurrence` never produces more than ~24h), plus an LRU/size cap on both caches and per-session rate limits on the seed.

**Resolution:** `MAX_SCHEDULE_HORIZON_MS` is one week relative to the signed `createdAt`, enforced by `isValidGoing` on every browser and by `processEnvelopeData` on the seed. Cache-size and rate caps are now implemented under M5.

### M2. Live voice call drops silently on connection failure — **FIXED in `fix/h1-m1-m2-m3`**

> Confirmed FR-20/US-16 violation; both connection-loss handlers now emit
> `The voice connection was lost.` before tearing down the panel.

- Incoming-audio `connectionstatechange` → `dropIncomingAudio` with no notice (`src/internet/rtc.ts:783-790`).
- Outgoing-audio → `closeAudio(false)` (`src/internet/rtc.ts:1064-1071`).

FR-20 explicitly: *"Losing a peer connection … MUST NOT remove a media panel without a notice."*

**Probe result:** live call, remote browser closed → local panel disappeared, `toast = null`.

**Fix:** emit `onAudioNotice('The voice connection was lost.')` in both handlers (image transfers already do this correctly via `failIncomingImage`).

### M3. `__proto__` keys escape the signature — **FIXED in `fix/h1-m1-m2-m3`**

> Canonicalisation now builds records with a null prototype, so `__proto__` is
> an ordinary signed key; injected content invalidates the envelope signature.

`canonicalJson`'s `sortValue` (`src/internet/bytes.ts:49-53`) assigns into a plain `{}` — `sorted['__proto__'] = …` hits the prototype setter instead of creating an own property, so **`__proto__` keys are silently dropped from the signed canonical form**.

**Probe result:** took a valid signed envelope, injected `payload.__proto__ = {"injected": "unsigned data"}` → `verifyEnvelope` still returns it, injected content intact. Any relay can modify that content in transit without breaking the signature; it also makes distinct envelopes share a dedup hash. No prototype-pollution gadget found in current consuming code (everything reads named fields or spreads), so impact today is an integrity-invariant break rather than RCE — but it's a loaded gun for future code.

**Fix:** build `sorted` with `Object.create(null)`, or reject any object containing `__proto__` keys during verification.

### M4. `mesh-peers` accepted from any peer, uncapped, with per-entry IDB writes — **FIXED**

`src/internet/mesh.ts:454-459` handles `mesh-peers` without checking `peer.isSeed`; `isPeerInfo` only checks string types (no humanId↔publicKey binding); no cap on array length. The app then calls `considerPeer` + `savePeerRegistryEntry` **per entry** (`src/internet/app.ts:231-238`). Any connected peer can pollute the registry, direct unsolicited connection attempts at arbitrary humans, and amplify one 200KB message into thousands of IndexedDB writes.

**Fix:** accept `mesh-peers` only from the seed (the only legitimate source in this design), validate the ID↔key binding, cap list length, batch the IDB writes.

**Resolution:** `mesh-peers` is now accepted only when `peer.isSeed`. The unsigned list is capped at 512 entries, deduplicated, normalized to `{humanId, publicKey}`, and every entry must carry a canonical 88-bit ID bound to a valid raw P-256 key (`parsePeerAnnouncement` in `src/internet/peer-announcements.ts`). The in-memory registry is bounded with live-peer-aware eviction; the app persists a whole announcement in one IndexedDB transaction, and the stored registry is capped at 512 newest records on load and after batch writes. Regressions cover non-seed rejection, malformed and mismatched entries, invalid curve points, deduplication, caps, and property normalization. `npm test` is 108/108 and typecheck is clean.

### M5. Seed has no resource bounds — **FIXED**

Unlimited WS sessions, one werift `RTCPeerConnection` per `bootstrap-offer` with no auth or rate limit (`server/index.ts:282-319`), no per-session envelope rate limit. Combined with M1 this makes the shared seed cheaply exhaustible. Some exposure is inherent to a permissionless design, but connection caps, per-IP limits, and offer rate limits are standard and missing.

**Fix:** cap sessions and authenticated pending bytes, add authentication and message-rate deadlines, cap the cache by entries and bytes, rate-limit bootstrap offers and peer-list requests, and debounce peer broadcasts.

**Resolution:** Sessions are capped at 512 globally, 32 per IPv4 address, and 32 per IPv6 `/64` prefix. Addresses are normalized (IPv4-mapped IPv6 becomes IPv4) and `X-Forwarded-For` is used only when `RENDEZVOUS_TRUST_PROXY=1`. Each session has a 60-second authentication deadline and a token bucket (100 capacity, 30/s refill, size-weighted); pre-auth envelopes are capped at 16 frames/256 KiB, bootstrap offers at one per 500 ms, ICE at 100 candidates, and peer-list requests at one per second. The forward cache is capped at 1,024 entries/4 MiB with oldest-first eviction, peer broadcasts are debounced by 250 ms, and only authenticated sessions receive broadcasts. The limits are configurable with `RENDEZVOUS_MAX_SESSIONS`, `RENDEZVOUS_MAX_PER_IPV4`, and `RENDEZVOUS_MAX_PER_IPV6_PREFIX`.

---

### H3. Follow-up signals trusted the transfer ID alone — **FIXED**

A malicious *verified* being who saw a relayed `SIGNAL` could answer, cancel, end, or mute another being's transfer: `handleWebRtcSignal` looked up by `transferId` only, and the decline/end/mute branches checked neither the author nor the channel. A forged `answer` could redirect an outgoing photo or voice transport; a forged `audio-end`/`image-decline` could kill it. Confirmed with a throwaway unit probe before the fix.

**Resolution:** every follow-up now requires `envelope.author` to be the stored sender/target **and** `payload.channelId` to match the transfer. `audio-end`/`audio-decline` close only the named session instead of every audio session. Regressions in `tests/unit/rtc.test.ts` assert that a second verified identity cannot answer, decline, or end another being's transfer.

### M6. Clients had no volume bound on GOINGs — **FIXED**

M1 capped `scheduledAt` but not volume. Every valid `GOING` was kept in `announcements`/`goingEnvelopes`/`seen`, written to IndexedDB, and replayed on load. An anonymous peer could publish many distinct 200 KB GOINGs from throwaway identities, fill the profile's quota, and inflate rendering. `beings` was also never pruned. Strict payload validation now rejects padding fields, but an unbounded count of small envelopes was still enough to exhaust storage.

**Resolution:** strict payload validation removes the 200 KB padding path. The board caps announcements at 512 (evicting non-own, soonest-expiring first), dedup IDs at 4,096, known beings at 2,048 (pruning unverified entries older than 24 hours), the mesh cache at 512 and its dedup map at 4,096, and IndexedDB at 512 stored GOINGs/32 KiB per row. Startup re-verifies and purges invalid rows.

---

## 2026-11-30 — Relay-counter and validation review

Review date: 2026-11-30. Scope: the current working tree, including the uncommitted relay-counter and strict-validation work. `npm test` is 118/118 and `npm run typecheck` is clean at review time. The e2e suite was not rerun because another Playwright process owned port 8799.

### N1. Malicious seed stats timestamp can crash every client render — **FIXED**

`parseSeedRelayStats` accepts any positive safe integer for `startedAt` and `observedAt` (`src/internet/relay-stats.ts:181-215`; `asTimestamp` at `:230`). `renderSeedRelayCard` passes those values to `formatTrafficDate` (`src/internet/app.ts:1991`), which calls `Intl.DateTimeFormat.format` without a guard (`src/internet/app.ts:3098`). Values above the `Date` maximum (`8.64e15`) throw `RangeError: Invalid time value`.

**Probe result:** `parseSeedRelayStats({ observedAt: 9007199254740991, ... })` returns a snapshot; formatting that timestamp throws. A malicious or compromised seed, or an attacker-controlled `?seed=` link (L7), can send such a snapshot. The app stores it in `seedStats`; opening the traffic page throws inside `render()`, and every later render keeps throwing. Reloading clears the stored snapshot, but the seed can resend it.

**Fix:** reject timestamps outside the `Date` range (and ideally `observedAt <= Date.now() + clock skew`) in `parseSeedRelayStats`, and guard `formatTrafficDate` with a fallback.

**Resolution:** `asTimestamp` rejects values above `MAX_RELAY_TIMESTAMP_MS` (`8.64e15`), and `parseSeedRelayStats` rejects observations more than five minutes ahead of the client clock. `formatTrafficDate` now catches formatter errors and returns `unknown`. Regressions in `tests/unit/relay-stats.test.ts` cover both the `Date`-range and future-observation paths.

### N2. Persistent relay dedup state was unbounded — **FIXED**

The in-memory `RelayCounter.seen` map was capped at 10,000 entries, but persistence was not: `recordRelay` called `saveRelaySeen` and rewrote the whole totals/day map on every relay, the store had no count cap, and `loadRelayCounterState` used `fresh.includes()` (O(n²)). A peer could sign many distinct `PING`s or week-long `GOING`s and force unbounded IndexedDB growth and expensive reloads.

**Resolution:** relay dedup writes are now batched. The app queues pending digests and totals and flushes at most every 250 ms or 64 entries (`src/internet/app.ts:361-395`), not once per relay. `saveRelaySeenEntries` writes one IDB transaction and enforces `MAX_STORED_RELAY_SEEN` (`src/internet/store.ts:534`); `selectRelaySeenEntries` keeps the longest-lived valid digests and deletes expired, invalid, and excess rows on load and prune (`src/internet/relay-stats.ts:184`). The five-minute tick still reclaims expired state (`src/internet/app.ts:808-812`). Regressions cover the bounded selector and the timestamp paths in `tests/unit/relay-stats.test.ts`.

**Residual:** the batch queue is process-memory only; an immediate page close can lose the last few dedup digests, which may allow those specific messages to be counted again after reload.

### N3. Seed-stat snapshots can force expensive client rendering — **CONFIRMED**

`parseSeedRelayStats` accepts up to 4,096 day entries (`src/internet/relay-stats.ts:26,198`). `renderRelayDays` creates a fresh `Intl.DateTimeFormat` for every row (`src/internet/app.ts:2002-2018`; `formatRelayDay` at `:3079`). The client accepts `mesh-stats` from the seed without a client-side rate limit (the `mesh-stats` branch in `src/internet/mesh.ts`). A malicious seed can repeatedly send 4,096-day snapshots; each animation frame rebuilds thousands of rows and formatters, freezing the page even when the timestamps are valid.

**Fix:** throttle accepted stats, use one shared formatter, and consider lazy or virtualized day rendering.

### N4. ECDSA signature malleability defeats envelope dedup — **CONFIRMED (pre-existing)**

`verifyText` accepts both `(r, s)` and `(r, n−s)` for P-256. `envelopeId` hashes the whole envelope including the signature, and `envelopeTransportKey` also includes the signature.

**Probe result:**

```text
original verifies: true
malleated verifies: true
same envelope id: false
```

Anyone who observes a valid public `PING`/`GOING` can republish the same logical message with the alternate signature and a different envelope ID, bypassing flood-once dedup. This does not bypass identity, consent, or media checks; it doubles cache, relay, and counter entries and weakens future dedup invariants. This is not introduced by the relay-counter work, but it remains in the current tree.

**Fix:** canonicalise to low-S signatures (accepting both temporarily for older clients), or deduplicate relays by the signed body digest that excludes the signature.

### N5. M5 residual: server limits are global, not per-IP — **FIXED**

The new server bounds are real, but `MAX_SESSIONS = 512` is global and counts unauthenticated sessions (`server/index.ts:40,530`). The token bucket is per session (`:117`), not per IP. One attacker can open 512 WebSockets, wait out the 60-second authentication timers, and repeat, locking legitimate clients out. With many authenticated peers, `broadcastPeers` is also O(sessions²). M5 is improved but not fully closed; per-IP limits and authenticated-session reservation/eviction are still missing.

**Resolution:** admission is now capped at 32 live sessions per IPv4 address and 32 per IPv6 `/64` prefix, alongside the global 512. IPv4-mapped IPv6 addresses normalize to IPv4, and IPv6 is grouped by `/64` because one host can bind many `/128` privacy addresses. `X-Forwarded-For` is honoured only with `RENDEZVOUS_TRUST_PROXY=1`; the limits are configurable. Authenticated-session reservation/eviction remains a possible future refinement, but one address or prefix can no longer consume the whole global budget by itself.

## 2026-12-03 — Seed identity and archive replication (design)

Review date: 2026-12-03. Scope: planned ephemeral seed identity, 200 MB MMMM relay cache,
manifest records, generic envelope fetch, background archive replication, and peer-side
record pinning. These controls are implementation requirements, not verified fixes; none of
this work is in the current tree yet.

### S1. Seed identity rotates and is not a trust anchor — **PLANNED**

- The seed generates a fresh P-256 keypair at process start and keeps it in memory only. No
  private key is written to disk, and the being ID rotates on restart or redeploy.
- The stable deployment address is the configured origin/domain plus TLS. Clients label the
  connected seed `seed: <domain>` and treat it as untrusted infrastructure. There is no seed
  verification, pinning, or “trusted seed” state.
- The seed declares `untrustable: true` in its signed `PING`. Clients must not offer
  verification or pinning for it and must clear any existing pin when they observe the
  declaration. The flag is self-signed, so another peer cannot set it on the seed’s behalf,
  and it grants no privileges.
- The seed may sign its own `PING` and fetched-envelope responses. Clients verify every
  signature and ID; the seed still cannot author messages as another being.
- Deployment policy forbids the seed from joining an MMMM game, sealing, revealing, scoring,
  witnessing a record, or acting as an image/audio endpoint. Its verified-only signalling
  exemption is by connection role.
- Residual: the domain/TLS still identifies the deployment, but a rotating seed ID provides
  no long-term authenticity by itself. Untrustable is a self-declaration, not a security
  boundary.

### S2. The 200 MB archive cache is a memory/eviction DoS target — **PLANNED**

- Keep the existing global session cap, per-IPv4 and per-IPv6-`/64` caps, 60-second auth
  deadline, and size-weighted per-session token bucket.
- Add a global MMMM byte budget, a per-record maximum, and per-game/per-publisher fair-share
  quotas so one identity cannot fill the whole cache.
- Evict by least-recently-used order; there is no time-based expiry. Live and complete
  entries compete for the same budget. Never replay the whole 200 MB at connection time.
- Background archive replication must use a per-peer queue with a low byte-rate cap, a
  global egress cap, deduplication/acknowledgement, and a pause whenever live game traffic is
  pending, the peer is in a game, the tab is hidden, or the data channel is backed up.
- Account serialized bytes separately from V8 heap overhead and leave deployment headroom.
- Residual: permissionless identities can churn LRU; the seed cache is process-memory only
  and is lost on restart.

### S3. Generic envelope fetch can be abused for amplification or enumeration — **PLANNED**

- Accept fetch requests only from authenticated mesh sessions. Rate-limit requests per
  session and cap both the number of requested IDs and the response bytes.
- Respond only to the requester, never broadcast a response. If wants are broadcast, add
  random jitter and deduplicate responses.
- Serve only envelopes already validated on ingest; verify the ID and signature, and never
  serve malformed, expired, or unvalidated rows.
- Do not offer a general cache listing. Envelope IDs are SHA-256 content hashes; a peer may
  fetch only IDs it already knows from a manifest or message.
- Apply the same limits to the seed and browser peers; the seed is not a privileged source.
- Residual: anyone with a manifest can fetch its envelopes while a holder retains them.

### S4. Record compaction must not be attacker-controlled — **PLANNED**

- Do not delete round envelopes merely because a `record-offer` or `record-chunk` claims a
  `gameId`. Verify the complete chunk set, decoded `bodySize`, SHA-256 digest, and
  `roomId`/`gameId` first.
- Delete only envelopes actually covered by the verified record. Do not delete unrelated
  rounds, live games, or another record variant for the same game.
- Cap manifest IDs and record bodies, reject duplicates/malformed IDs, and rate-limit record
  traffic.
- If records become manifests, the seed needs no compaction and must not interpret game
  bodies beyond the minimum needed for fetch/caching.
- Residual: a record with a valid digest is still only evidence; clients must verify the
  signed envelopes, commitments, and scores.

### S5. Peer record storage can exhaust quota — **PARTIALLY IMPLEMENTED**

- Current tree: game records are capped at **128 MiB and 65,536 rows**, each record at
  512 KiB, evicting the oldest `endedAt` first. Round receipts use the same budget. The
  remaining work is pinning.
- Pin records for games played by any local mask. The 128 MiB budget then applies to archive
  records only, or the app stops saving new records when owned records alone exceed it;
  never silently evict owned games.
- Use `navigator.storage.estimate()` to adapt downward and surface whether
  `navigator.storage.persist()` was granted. Persistence is best-effort: private browsing,
  quota pressure, or clearing site data can still remove records.
- Keep a lightweight metadata index for lazy loading. Do not load the full 128 MiB archive
  into memory at startup, and do not render unverified or malformed stored records.
- When the last record for a dead room is removed, remove the dead-room entry and its graph
  node. If a manifest remains but envelopes are missing, show the record as missing data
  rather than verified.
- Residual: owned records can grow past the archive budget up to the browser quota; export
  and explicit user deletion are the only hard guarantees.

## 2026-12-06 — Round closeness receipts (design)

### C1. Receipts fix local loss, not cross-peer discovery — **PLANNED**

Round receipts are now persisted locally at every completed round and merged into world
history, so an early end, timeout, reload, or later game-record eviction no longer removes
the rounds that already scored. The remaining gap is distribution:

- There is no `round-receipt` wire kind or offer/fetch flow. A peer only holds receipts for
  rounds it observed live or reconstructed from a final game record.
- The seed can cache opaque MMMM envelopes, but it has no record/receipt index. A peer that
  does not know a receipt ID cannot ask for it, and a receipt cached for someone else is
  ignored by target checks.
- The local caps are 128 MiB / 65,536 game records and 128 MiB / 65,536 round receipts,
  each evicting the oldest `endedAt` first. Owned or especially close pair history may need
  pinning or a larger browser quota.
- Final records duplicate their rounds' receipts. A future compaction step must choose
  between deleting covered receipts, retaining them as a local backup, or rolling them into
  a pair ledger without losing evidence.

Required follow-up:

- Add a signed receipt offer/fetch path, either as a new MMMM kind or as an extension of the
  existing record offer/chunk flow, with target binding and a bounded response.
- Add a manifest or digest discovery path so receipts can be requested without already
  knowing every ID.
- Verify the full round evidence before accepting a receipt, dedupe by room/game/round, and
  cap requests, bytes, and per-publisher share.
- Decide how receipts interact with record witnesses, pinning, and the planned 200 MB
  browser archive budget.
- Keep the axiom: the world map remains local and never becomes complete.

Residual: even with receipt sharing, a peer can only display history it has actually
received and verified.

## 2026-12-06 — Local bans and roster divergence (design review)

### B1. A local ban can fragment the room and strand a player — **ACCEPTED FOR NOW**

A ban is always local: no envelope is sent, no other peer is told, and the ban list is never
gossiped. However, a ban does change the banner's signed roster claim. Because confirmation
requires mutual inclusion, excluding one being can prevent the full roster from confirming.
Each client then chooses the largest mutually agreeing set containing itself, with the
existing lowest-ID / lowest-hash tie-break.

With five players A–E, if A bans B:

- A's largest set is `A + C + D + E`.
- B's largest set is `B + C + D + E`.
- The other three see two equal-size sets and pick one by tie-break.
- The losing side is stranded alone and cannot start a 2+ game.

So a ban can indirectly remove the banned player from the room's main game, even though
nobody else banned them. The reverse is also possible: if the tie-break favors B, A is the
one stranded. In a two-player room, banning the only other player necessarily ends the game
because no two-player confirmed set remains.

This is not a protocol-level global ejection and is not a security bug. It is the unavoidable
cost of both staying in the same game and refusing to validate that player's submissions; a
valid shared round requires a mutually confirmed roster. The current product decision is to
keep the local-roster behavior and treat it as a known tradeoff.

Options if this becomes a problem:

1. Warn explicitly in the in-room ban confirmation that the room may split or end.
2. Disable in-room bans; require leaving the room before the ban takes effect.
3. Defer the ban until the banner leaves the room, so the current roster is unchanged.
4. Add a spectator mode where the banner stays but leaves the game, which still changes the
   game roster and needs its own rules.

### B2. Roster tie-break is locale-sensitive — **FIXED**

`compareRoster()` used `localeCompare()`, and `sortedRoster()` used it to build the candidate
universe. The spec says the tie-break uses the lowest canonical being ID, which must be a
locale-independent code-unit comparison. Both now compare ID strings by code unit. A
regression test covers two equal-size sets where locale ordering would choose the wrong side.
Peers in different locales now choose the same equal-size confirmed set during a divergence.

### B3. Record-body canonical sorting still uses localeCompare — **OPEN**

`recordBody()` sorts seal authors, reveal authors, score rows, and envelope authors/signatures
with `localeCompare()`. Those arrays feed the canonical JSON and the SHA-256 record digest.
Peers in different locales can therefore compute different digests for the same record and
reject each other's witness offers. Migrate these canonical sorts to the same code-unit
comparison. This changes new record digests, so treat it as a record-format migration:
existing records remain readable, but new records need the new comparator.

## 🟡 Low severity / hardening

| # | Issue | Location |
|---|-------|----------|
| L1 | ~~`startImageOffer`/`startAudioOffer` re-entry guard~~ — **fixed**: `startImageOffer` returns when `transfer.pc` exists and `startAudioOffer` sets `negotiating` synchronously | `src/internet/rtc.ts:677`, `src/internet/rtc.ts:1307` |
| L2 | ~~Pending offers/requests uncapped, no proactive expiry, duplicate transfer ID overwrite~~ — **fixed**: capped at 16 each, duplicate IDs rejected, and both expire after 120 s with a visible notice | `src/internet/rtc.ts:514, 595` |
| L3 | ~~Mesh `pendingIce` unbounded~~ — **fixed**: capped at 100 like RTC; bootstrap candidates also capped at 100 | `src/internet/mesh.ts:722` |
| L4 | ~~`audio-mute` spoofing~~ — **fixed**: requires the current transfer ID, counterparty, and channel | `src/internet/rtc.ts:666` |
| L5 | ~~Fatal-start error message and modal title unescaped~~ — **fixed**: the start error is escaped in `src/internet/main.ts`; `modalShell` escapes its title | `src/internet/main.ts:20`, `src/internet/app.ts:2682` |
| L6 | ~~No CSP or security headers~~ — **fixed**: CSP with `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, and `Permissions-Policy` | `server/index.ts` |
| L7 | `?seed=<url>` points the client at an arbitrary seed with no warning — a phishing link gives an attacker full gossip visibility + injection position. Documented feature, but consider a visible indicator when the seed is non-default | `src/internet/mesh.ts:914-925` |
| L8 | ~~Seed broadcasts to unauthenticated sessions / stale duplicate sessions~~ — **fixed**: broadcasts require `welcomed`; a re-auth closes the old session | `server/index.ts:120-125, 220` |

---

## Spec compliance notes

- **Internal spec contradiction:** US-5/US-6/FR-13 say verification *"does not gate media"*, while FR-16/17/18 and the README require mutual verification for media. The implementation gates (correctly, per the more specific requirements) — the spec should be reconciled.
- **FR-18 channel-naming rule** (*"accepted only when it names a channel the recipient is viewing or has announced in"*) is enforced only for `image-offer`/`audio-request`, not for follow-up `offer`/`answer`/`ice`/`accept` signals. The `transferId` binding makes this largely equivalent in practice, but it's a literal deviation.
- Everything else checked matches: PING 3min/presence 5min, `T+3` expiry, 100-connection budget shared mesh+media, 20% jittered rotation sparing verified/busy/seed peers, one-outgoing-image rule, uncapped audio by default with an optional local cap, mask lifecycle, traffic-view constraints.

## Test infrastructure observations

- **Orphaned servers:** `webServer.command: npm start` leaves the node child alive after Playwright teardown (three orphans had to be killed between runs; one run failed with `EADDRINUSE`). Use `node dist-server/index.js` directly in `playwright.config.ts:27`.
- **Browser sensitivity:** with system Chromium 156 (`PLAYWRIGHT_CHROMIUM_PATH=/usr/bin/chromium`), 4 tests fail (CSS computed-style and timing assertions); all pass with the bundled browser. Pin the browser in CI.
- **Coverage added during fixes:** malformed-ID envelopes (H1), far-future `GOING` (M1), `__proto__` payloads (M3), connection-drop notices (M2), malformed seed requests (H2), hostile peer announcements (M4), seed-stat timestamp bounds (N1), and relay digest bounds (N2). The existing suite covers happy paths and many failure paths well.

---

## Bottom line

The cryptographic and consent architecture is sound. The input boundary is strict at every layer: H1–H3 and M1–M6 are fixed, including the seed resource caps and per-address admission, author-bound follow-ups, strict per-message schemas, client-side flood bounds, request expiry, and escaping/headers hardening, while L1–L6 and L8 are closed. N1 and N2 are now fixed: untrusted seed timestamps are bounded and guarded, and relay dedup persistence is batched and capped. N3 (expensive seed-stat rendering), pre-existing signature malleability (N4), and L7's unmarked custom-seed link remain open. No provider dependency advisories are outstanding (`npm audit --omit=dev` is clean).

### Suggested fix order

1. H2 — try/catch URL parsing in server request + upgrade handlers (smallest, kills a one-request DoS).
2. H1 — ID format validation in `verifyEnvelope` + seed-side rejection + guarded display helpers.
3. M1 — `scheduledAt` horizon cap + cache size caps.
4. M3 — null-prototype canonicalization (or `__proto__` rejection).
5. M2 — connection-drop notices for voice.
6. M4/M5 — seed-only `mesh-peers`, validation, caps, rate limits.
7. H3/M6 — counterparty-bound follow-ups and client volume caps.
8. Remaining L-tier: a visible indicator when a non-default custom seed is in use.
9. N3 — throttle and optimize seed-stat rendering.
10. N4 — canonical low-S signatures or body-digest relay dedup.
11. N5 — per-IP limits and authenticated-session reservation.
