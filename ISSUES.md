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

`verifyEnvelope` (`src/rdz/crypto.ts:90-98`) validates `rendezvousId` only as `typeof string`. Rendering then calls `idToWords`/`idToEmoji` **unguarded** (`src/rdz/ids.ts:27` throws on any non-11-byte ID) via:

- `uniqueWordDisplay` in `renderChannelCard` (`src/rdz/app.ts:1409`)
- `filterChannels` (`src/rdz/state.ts:146`)
- `renderChannel` (`src/rdz/app.ts:1492`)

**Probe result:** a permissionless peer (fresh key, no verification needed) sends one `GOING` with `rendezvousId: 'not-a-valid-id'` through the seed:

- Victim page throws `Identifier must be 88 bits.` on **every render** — humans list freezes, toasts/modals/channel navigation all stop working (render dies before those regions patch).
- The seed **caches and replays it to every new visitor** (second victim bricked on arrival).
- The victim **persists it to IndexedDB** (`src/rdz/app.ts:334-336`) — reload bricks it again with no network involved.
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

`isValidGoing` (`src/rdz/crypto.ts:158`) bounds `createdAt` but **not `scheduledAt`**. A `GOING` scheduled +100 years is valid, cached until `scheduledAt + 3min`, and replayed to every new peer. Neither the client cache (`src/rdz/mesh.ts:82`) nor the seed cache (`server/index.ts:56`) has any size cap — `prune()` only removes expired entries.

**Probe result:** 150 far-future `GOING`s from one peer → seed `/health.cached` grew 5 → 157, no eviction. Memory DoS + replay amplification against shared infrastructure; on clients it also grows `announcements`/`seen` maps and the IDB `messages` store.

**Fix:** cap the scheduling horizon (e.g. `scheduledAt <= createdAt + 24h` — the UI's own `parseTime`/`nextOccurrence` never produces more than ~24h), plus an LRU/size cap on both caches and per-session rate limits on the seed.

**Resolution:** `MAX_SCHEDULE_HORIZON_MS` is one week relative to the signed `createdAt`, enforced by `isValidGoing` on every browser and by `processEnvelopeData` on the seed. Cache-size and rate caps are now implemented under M5.

### M2. Live voice call drops silently on connection failure — **FIXED in `fix/h1-m1-m2-m3`**

> Confirmed FR-20/US-16 violation; both connection-loss handlers now emit
> `The voice connection was lost.` before tearing down the panel.

- Incoming-audio `connectionstatechange` → `dropIncomingAudio` with no notice (`src/rdz/rtc.ts:783-790`).
- Outgoing-audio → `closeAudio(false)` (`src/rdz/rtc.ts:1064-1071`).

FR-20 explicitly: *"Losing a peer connection … MUST NOT remove a media panel without a notice."*

**Probe result:** live call, remote browser closed → local panel disappeared, `toast = null`.

**Fix:** emit `onAudioNotice('The voice connection was lost.')` in both handlers (image transfers already do this correctly via `failIncomingImage`).

### M3. `__proto__` keys escape the signature — **FIXED in `fix/h1-m1-m2-m3`**

> Canonicalisation now builds records with a null prototype, so `__proto__` is
> an ordinary signed key; injected content invalidates the envelope signature.

`canonicalJson`'s `sortValue` (`src/rdz/bytes.ts:49-53`) assigns into a plain `{}` — `sorted['__proto__'] = …` hits the prototype setter instead of creating an own property, so **`__proto__` keys are silently dropped from the signed canonical form**.

**Probe result:** took a valid signed envelope, injected `payload.__proto__ = {"injected": "unsigned data"}` → `verifyEnvelope` still returns it, injected content intact. Any relay can modify that content in transit without breaking the signature; it also makes distinct envelopes share a dedup hash. No prototype-pollution gadget found in current consuming code (everything reads named fields or spreads), so impact today is an integrity-invariant break rather than RCE — but it's a loaded gun for future code.

**Fix:** build `sorted` with `Object.create(null)`, or reject any object containing `__proto__` keys during verification.

### M4. `mesh-peers` accepted from any peer, uncapped, with per-entry IDB writes — **FIXED**

`src/rdz/mesh.ts:454-459` handles `mesh-peers` without checking `peer.isSeed`; `isPeerInfo` only checks string types (no humanId↔publicKey binding); no cap on array length. The app then calls `considerPeer` + `savePeerRegistryEntry` **per entry** (`src/rdz/app.ts:231-238`). Any connected peer can pollute the registry, direct unsolicited connection attempts at arbitrary humans, and amplify one 200KB message into thousands of IndexedDB writes.

**Fix:** accept `mesh-peers` only from the seed (the only legitimate source in this design), validate the ID↔key binding, cap list length, batch the IDB writes.

**Resolution:** `mesh-peers` is now accepted only when `peer.isSeed`. The unsigned list is capped at 512 entries, deduplicated, normalized to `{humanId, publicKey}`, and every entry must carry a canonical 88-bit ID bound to a valid raw P-256 key (`parsePeerAnnouncement` in `src/rdz/peer-announcements.ts`). The in-memory registry is bounded with live-peer-aware eviction; the app persists a whole announcement in one IndexedDB transaction, and the stored registry is capped at 512 newest records on load and after batch writes. Regressions cover non-seed rejection, malformed and mismatched entries, invalid curve points, deduplication, caps, and property normalization. `npm test` is 108/108 and typecheck is clean.

### M5. Seed has no resource bounds — **FIXED**

Unlimited WS sessions, one werift `RTCPeerConnection` per `bootstrap-offer` with no auth or rate limit (`server/index.ts:282-319`), no per-session envelope rate limit. Combined with M1 this makes the shared seed cheaply exhaustible. Some exposure is inherent to a permissionless design, but connection caps, per-IP limits, and offer rate limits are standard and missing.

**Fix:** cap sessions and authenticated pending bytes, add authentication and message-rate deadlines, cap the cache by entries and bytes, rate-limit bootstrap offers and peer-list requests, and debounce peer broadcasts.

**Resolution:** Sessions are capped at 512, with a 60-second authentication deadline. Each session has a token bucket (100 capacity, 30/s refill, size-weighted), pre-auth envelopes are capped at 16 frames/256 KiB, bootstrap offers at one per 500 ms, ICE at 100 candidates, and peer-list requests at one per second. The forward cache is capped at 1,024 entries/4 MiB with oldest-first eviction, peer broadcasts are debounced by 250 ms, and only authenticated sessions receive broadcasts. No per-IP limit is implemented; the global session cap and per-session buckets are the current boundary.

---

### H3. Follow-up signals trusted the transfer ID alone — **FIXED**

A malicious *verified* being who saw a relayed `SIGNAL` could answer, cancel, end, or mute another being's transfer: `handleWebRtcSignal` looked up by `transferId` only, and the decline/end/mute branches checked neither the author nor the channel. A forged `answer` could redirect an outgoing photo or voice transport; a forged `audio-end`/`image-decline` could kill it. Confirmed with a throwaway unit probe before the fix.

**Resolution:** every follow-up now requires `envelope.author` to be the stored sender/target **and** `payload.channelId` to match the transfer. `audio-end`/`audio-decline` close only the named session instead of every audio session. Regressions in `tests/unit/rtc.test.ts` assert that a second verified identity cannot answer, decline, or end another being's transfer.

### M6. Clients had no volume bound on GOINGs — **FIXED**

M1 capped `scheduledAt` but not volume. Every valid `GOING` was kept in `announcements`/`goingEnvelopes`/`seen`, written to IndexedDB, and replayed on load. An anonymous peer could publish many distinct 200 KB GOINGs from throwaway identities, fill the profile's quota, and inflate rendering. `beings` was also never pruned. Strict payload validation now rejects padding fields, but an unbounded count of small envelopes was still enough to exhaust storage.

**Resolution:** strict payload validation removes the 200 KB padding path. The board caps announcements at 512 (evicting non-own, soonest-expiring first), dedup IDs at 4,096, known beings at 2,048 (pruning unverified entries older than 24 hours), the mesh cache at 512 and its dedup map at 4,096, and IndexedDB at 512 stored GOINGs/32 KiB per row. Startup re-verifies and purges invalid rows.

## 🟡 Low severity / hardening

| # | Issue | Location |
|---|-------|----------|
| L1 | ~~`startImageOffer`/`startAudioOffer` re-entry guard~~ — **fixed**: `startImageOffer` returns when `transfer.pc` exists and `startAudioOffer` sets `negotiating` synchronously | `src/rdz/rtc.ts:677`, `src/rdz/rtc.ts:1307` |
| L2 | ~~Pending offers/requests uncapped, no proactive expiry, duplicate transfer ID overwrite~~ — **fixed**: capped at 16 each, duplicate IDs rejected, and both expire after 120 s with a visible notice | `src/rdz/rtc.ts:514, 595` |
| L3 | ~~Mesh `pendingIce` unbounded~~ — **fixed**: capped at 100 like RTC; bootstrap candidates also capped at 100 | `src/rdz/mesh.ts:722` |
| L4 | ~~`audio-mute` spoofing~~ — **fixed**: requires the current transfer ID, counterparty, and channel | `src/rdz/rtc.ts:666` |
| L5 | ~~Fatal-start error message and modal title unescaped~~ — **fixed**: the start error is escaped in `src/main.ts`; `modalShell` escapes its title | `src/main.ts:20`, `src/rdz/app.ts:2682` |
| L6 | ~~No CSP or security headers~~ — **fixed**: CSP with `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, and `Permissions-Policy` | `server/index.ts` |
| L7 | `?seed=<url>` points the client at an arbitrary seed with no warning — a phishing link gives an attacker full gossip visibility + injection position. Documented feature, but consider a visible indicator when the seed is non-default | `src/rdz/mesh.ts:914-925` |
| L8 | ~~Seed broadcasts to unauthenticated sessions / stale duplicate sessions~~ — **fixed**: broadcasts require `welcomed`; a re-auth closes the old session | `server/index.ts:120-125, 220` |

---

## Spec compliance notes

- **Internal spec contradiction:** US-5/US-6/FR-13 say verification *"does not gate media"*, while FR-16/17/18 and the README require mutual verification for media. The implementation gates (correctly, per the more specific requirements) — the spec should be reconciled.
- **FR-18 channel-naming rule** (*"accepted only when it names a channel the recipient is viewing or has announced in"*) is enforced only for `image-offer`/`audio-request`, not for follow-up `offer`/`answer`/`ice`/`accept` signals. The `transferId` binding makes this largely equivalent in practice, but it's a literal deviation.
- Everything else checked matches: PING 3min/presence 5min, `T+3` expiry, 100-connection budget shared mesh+media, 20% jittered rotation sparing verified/busy/seed peers, one-outgoing-image rule, 1-min audio cap, mask lifecycle, traffic-view constraints.

## Test infrastructure observations

- **Orphaned servers:** `webServer.command: npm start` leaves the node child alive after Playwright teardown (three orphans had to be killed between runs; one run failed with `EADDRINUSE`). Use `node dist-server/index.js` directly in `playwright.config.ts:27`.
- **Browser sensitivity:** with system Chromium 156 (`PLAYWRIGHT_CHROMIUM_PATH=/usr/bin/chromium`), 4 tests fail (CSS computed-style and timing assertions); all pass with the bundled browser. Pin the browser in CI.
- **Coverage added during fixes:** malformed-ID envelopes (H1), far-future `GOING` (M1), `__proto__` payloads (M3), connection-drop notices (M2), malformed seed requests (H2), and hostile peer announcements (M4). The existing suite covers happy paths and many failure paths well.

---

## Bottom line

The cryptographic and consent architecture is sound. The input boundary is now strict at every layer: H1–H3 and M1–M6 are fixed, including the seed resource caps, author-bound follow-ups, strict per-message schemas, client-side flood bounds, request expiry, and escaping/headers hardening. L7's unmarked custom-seed link remains the only low-severity open item. No provider dependency advisories are outstanding (`npm audit --omit=dev` is clean).

### Suggested fix order

1. H2 — try/catch URL parsing in server request + upgrade handlers (smallest, kills a one-request DoS).
2. H1 — ID format validation in `verifyEnvelope` + seed-side rejection + guarded display helpers.
3. M1 — `scheduledAt` horizon cap + cache size caps.
4. M3 — null-prototype canonicalization (or `__proto__` rejection).
5. M2 — connection-drop notices for voice.
6. M4/M5 — seed-only `mesh-peers`, validation, caps, rate limits.
7. H3/M6 — counterparty-bound follow-ups and client volume caps.
8. Remaining L-tier: a visible indicator when a non-default custom seed is in use.
