# internet — Autonomous Implementation Brief

This file is the compact handoff from the specification conversation. It is context for implementation, not a replacement for the canonical spec.

- **Canonical product spec:** `docs/internet/SPEC.md`. If this brief and the spec conflict, the spec wins, and the spec should be corrected.
- **Deferred features:** `docs/internet/FUTURE_SPEC.md`.
- **Old product spec:** `docs/internet/SPEC_v0.md`, reference only.
- **Decisions made where the spec is silent:** `docs/internet/IMPLEMENTATION_DECISIONS.md`. Append every new implementation decision there.
- **Game spec:** `docs/mmmm/SPEC.md`. The base must remain complete without the game.

## Implementation status (2 Dec 2026)

- The base is served at `/internet/` and lives in `src/internet/`. The game shell is at `/mmmm/` and lives in `src/mmmm/`.
- The new RDZ app, WebRTC mesh, headless WebRTC seed, multi-mask UI/store, protocol, and automated tests are implemented.
- `npm test` and `npm run test:e2e` pass.
- `PING`, `GOING`, and `SIGNAL` travel only over WebRTC data channels. WebSocket is bootstrap-only. Relayed `PING`, `GOING`, and `MMMM` carry signed hop receipts; `SIGNAL` does not.
- Peer-assisted signalling, direct peer links, replay, dedup, the shared 100-connection budget, and 20% peer rotation are implemented.
- Multiple masks are implemented with one active identity, per-mask verification, and a mask switcher.
- `README.md` describes the current app.
- Local being nicknames and direct verified-being photo and voice requests are implemented. The top request toast and pending-request count and list are implemented for both direct and channel requests.
- Local being bans are implemented for US-25 and FR-28. The implementation checklist below
  records the shipped pieces and the remaining automated coverage.
- Network traffic includes durable count-only relay totals for this browser and in-memory totals for the connected seed, broken down by local day. Neither surface stores message content or peer metadata.
- Remaining deviations: no TURN, no universal reachability, seedless first contact is out of scope, and the peer registry only helps when a signalling path exists.

## Mission

Build the internet base as a permissionless, peer-to-peer application:

> A peer-to-peer application for anyone to experience the internet the way it was intended to. No accounts, no servers, pure freedom. The system is permissionless.

The 24/7 peer is optional infrastructure and must behave as an ordinary peer. No account, invite, allowlist, or approval is required to appear online, announce `GOING`, or participate.

## Current repository state

- `docs/internet/SPEC.md` is the new canonical spec and has no open questions.
- `docs/internet/FUTURE_SPEC.md` records deferred features and the archive policy.
- `docs/internet/SPEC_v0.md` is the previous spec, reference only.
- The base implementation is in `src/internet/`, `src/internet/ui/`, `src/internet/main.ts`, and `server/index.ts`.
- The playable game is in `src/mmmm/`. Its canonical spec is `docs/mmmm/SPEC.md`; rooms, games, records, witness signatures, the World Map, and seed events are implemented.
- The old implementation is archived under `archive/legacy/`.
- `README.md` describes both products.
- `docs/internet/SPEC.md` includes the multi-mask identity story and FR-19, and the implementation now follows it.
- `PING`/`GOING`/`SIGNAL` move only over WebRTC data channels. The seed is a headless WebRTC peer; WebSocket is bootstrap-only. Seedless first contact is explicitly out of scope.
- The active product calls participants **Beings**. A mask-local, default-off **Verified beings only** switch restricts direct mesh signalling to locally verified beings while keeping public presence open.

## Non-negotiable product behavior

### Landing page and channels

- Landing page shows the full list of beings currently online and the rendezvous channels. The large hero heading is **The Internet is Here**.
- The landing hero keeps the subtle elliptical orbit animation from the previous RDZ look: one slow dot, decorative only, absent from channel screens, and disabled for reduced motion.
- The masthead reads `rendezvous ✳ by [InstantHero mark]` and links to `https://instanthero.ca` in a new tab. The three intersecting lines are the RDZ mark and also appear in the top-bar brand button.
- The landing search field has a magnifying-glass icon.
- Rendezvous cards show a full distinguishing emoji prefix: minimum 3, maximum 11, computed against every known rendezvous before filtering and never clipped.
- The active mask appears in the landing online list and is marked as me.
- The active mask is never listed inside a rendezvous channel, even when it announced a `GOING` there.
- Selecting a verified being who is online opens that being's panel with direct `send photo` and `open voice` actions. The landing page is not informational-only.
- You cannot send a photo or open voice with yourself, with an unverified being, or with an offline being.
- A verified online being's panel and a channel participant row both offer `send photo` and `open voice`. Neither path requires the other.
- A direct request requires mutual local verification: the recipient also ignores `SIGNAL` from a being it has not verified.
- A channel screen lists beings grouped by announced `HH:mm`, ascending, with subtle separators.
- My own announcement is confirmed in a dedicated "your rendezvous" line above the groups. It is not listed as another participant.
- A being may appear multiple times if they announced multiple times.
- Each row shows online/offline state. Online rows offer `send photo` and `open voice`.
- Verified beings sort before unverified beings.
- Being rows show at least 6 distinguishing emoji, extended up to 11 and allowed to wrap; never a single ellipsized emoji.
- `T + 3` removes only that `GOING` announcement from the channel board. The being remains in the global online list and any other channel.
- There is no `T + 5` end. The channel screen closes only when the user explicitly leaves it.

### Incoming requests

- A request from a verified contact produces a toast at the top of the viewport on every screen, including the traffic page and above an open photograph.
- The toast names the sender's local nickname when set, the canonical identifier, the request type, and whether it came from a channel or directly. It does not steal focus or answer the request.
- A persistent count at the top of the page shows pending unanswered photo and voice requests. Hidden at zero.
- The count opens a list with the sender, request type and size or duration, arrival time, and origin: direct, a channel, or a pinned gathering circle's label plus channel identifier.
- Each request is accepted or declined from the list without opening its source channel.
- Requests from unverified beings are still ignored and are never counted, toasted, or listed.
- Pending request state is session-only and never persisted or shared.
- Request toasts are distinct from the bottom failure notices.

### Local safety

- Any being can be banned locally from a surface that shows its canonical identity. A ban is browser-level, shared across masks, stored in IndexedDB, and bounded to 1,024 entries.
- A ban is silent and never gossiped. The banned being is not notified, no other peer or the seed learns about it, and the ban does not hide this browser from the banned being.
- Banned traffic is dropped after signature and author-key verification, before state, relay, replay, counters, storage, or rendering. A `SIGNAL` authored by or addressed to a banned being is dropped.
- A ban tears down existing connections, image transfers, audio sessions, pending requests, and toasts. It hides the being from presence, channels, search, requests, and both products.
- A ban overrides verification without deleting it. Unbanning restores the verification and nickname, but does not replay traffic dropped during the ban.
- The connected seed is exempt by connection role. Local masks cannot be banned.
- The banned-beings list and unban action live in the local safety surface, never in a room payload or record.

### Identity and IDs

- Persistent P-256 keypair in IndexedDB; private key as a non-extractable `CryptoKey`.
- Identity is origin/profile scoped. Clearing site data creates a new identity. No recovery, no multi-device sync.
- Being ID = first 88 bits of `SHA-256(public key)`.
- Rendezvous ID = 88 random bits from a cryptographically secure generator.
- 88 bits render as 8 words from a fixed 2048-word list and 11 emoji from a fixed 256-emoji set.
- Both renderings encode the same canonical value.
- Display the shortest unambiguous prefix. On collision, extend the display. Canonical identity never changes.
- A short display is never used for verification. Verification uses the full 8 words / 11 emoji.
- Verification is per-being. There is no pairwise code. Compare the being's full 8-word sequence out of band and mark them verified locally.
- Verified state persists.

### Global presence

- `PING [being id] [created-at] [signature]`.
- Sent every 3 minutes by default, best effort. Send promptly when the page becomes visible.
- A valid `PING` marks the being online for 5 minutes from receipt.
- Presence expires locally after 5 minutes without a fresh `PING`.
- Bounded time rule: a message may be up to one minute ahead of the receiver's clock. Farther-future messages are invalid. This tolerates ordinary network and phone/desktop clock skew.
- `PING` uses flood-once relay.
- A signed `PING` may declare `untrustable: true`. That peer is never verified or pinned, and any existing verification/pin is cleared. The seed uses this declaration.
- Local auto-ban for invalid `PING` creators is deferred; it is separate from the personal ban in FR-28. The current build rejects the message.

### Rendezvous announcements

- `GOING [rendezvous id] [scheduled time] [created-at] [signature]`.
- Setting a rendezvous sends `GOING`; a guest may send `GOING` to announce attendance.
- Anyone may send `GOING` for any rendezvous ID.
- The same ID may have multiple scheduled times from different beings, or from the same being.
- Scheduled time is coordination only. It does not gate images, audio, or connections.
- `GOING` uses flood-once relay.
- A `GOING` remains valid until its scheduled time plus 3 minutes.
- Clients display every valid claim. There is no canonical time election.
- Deduplicate display of the same being + rendezvous + minute.

### Relaying and replay

- Every peer caches every valid, unexpired `PING` and `GOING` it has seen.
- Each unique message is forwarded at most once by each peer to known peers, excluding the sender.
- Deduplication is by hash of canonical signed bytes.
- On a new authenticated peer connection, replay all valid held messages, then continue live relay.
- Expired messages are purged.
- Images and audio are never cached or replayed by the relay layer.

### Peer graph and transport

- **FR-0 is the primary invariant:** `PING`, `GOING`, and `SIGNAL` travel only over WebRTC data channels. Never over WebSocket or HTTP.
- WebSocket/HTTPS is bootstrap-only: discovery and the first SDP/ICE exchange. Bootstrap messages are not application messages. The default seed is same-origin `/signal`, so LAN and tunnel clients share one seed.
- Peer-assisted signalling: connected peers relay `SIGNAL` and peer introductions over WebRTC for other peers.
- STUN: Google free STUN servers by default, or self-hosted.
- TURN is optional; do not promise universal reachability.
- A browser maintains at most 100 simultaneous WebRTC peer connections; known beings are not limited.
- Verified peers are prioritized for retention but count toward the 100 live connections.
- Every 5 minutes, replace 20% of non-priority connections with random new peers when available.
- Jitter refresh timers. Never drop a connection during an active image or audio session.
- Random candidates come from the browser's internal peer registry, built from peers learned from other peers.
- Persist the peer registry in IndexedDB.
- The seed may be disconnected after the first mesh connection.
- The default-off, mask-local **Verified beings only** preference blocks direct mesh links and `SIGNAL` traffic involving unverified beings. Enabling it closes existing unverified direct links; verification changes take effect immediately. The seed and public `PING`/`GOING` discovery remain available.

### Seed peer

- Default seed: `randezvous.instanthero.ca`.
- The seed is optional. Everything must work with zero configured seeds if at least one known peer exists.
- The seed is a long-running, in-memory-only headless WebRTC peer.
- It creates a fresh P-256 keypair per process, derives an ephemeral being ID, and appears in the being list as `seed: <domain>`. It declares itself untrustable, is never verified or pinned, and its being ID rotates on restart.
- It may receive, cache, replay, and forward `PING`, `GOING`, `SIGNAL`, and `MMMM` only over WebRTC data channels. It appends its signed receipt to relayed `PING`, `GOING`, and `MMMM`, including replays; `SIGNAL` is never receipted.
- It never joins an MMMM game, witnesses a record, or accepts/stores/relays images or audio.
- It has no durable state.
- It follows the same signature, dedup, expiry, and relay rules.
- The first connection to the seed may use one HTTPS/WebSocket SDP/ICE exchange, then WebRTC. Bootstrap messages are not application messages.
- When connected over WebRTC, the seed counts as one live peer connection.

### Connection authorization and SIGNAL

- `SIGNAL` carries WebRTC offer, answer, and ICE candidates.
- `SIGNAL` is target-addressed, signed by its creator, short-lived, carried flood-once, and never re-signed.
- `SIGNAL` is connection mechanics, not a user-visible message type.
- A client accepts a channel or media `SIGNAL` only from a being it has verified locally.
- The `SIGNAL` must name a channel the recipient is currently viewing or has an active `GOING` announcement in, or be a direct photo or voice request from a locally verified being.
- Follow-up offer, answer, and ICE signals stay bound to the transfer opened by the request and do not need separate channel authorization.
- A media connection completes only when both beings have verified each other locally.
- Unverified channel or media `SIGNAL` requests are ignored and never become pending requests. Mesh signalling remains permissionless under the verified-only policy.
- The seed bootstrap connection is exempt.
- Unverified peers may still relay messages; that does not grant them channel access.

### Images

- Images are chosen from a verified online being's panel or a channel participant row. Nothing is attached when setting a rendezvous.
- A direct photo request does not require an active channel or `GOING` announcement.
- Each send targets one recipient and one image.
- The sender chooses an image or reuses the last image sent.
- A sender may have only one outgoing image transfer in flight at a time.
- The next send unlocks only after the previous image is acknowledged as received, declined, or failed.
- The receiver must explicitly accept before any bytes transfer.
- The offer shows the sender and file size in MB only. No sender-supplied preview. Accepting is at the user's own risk.
- Only image MIME types. Default maximum 25 MiB.
- Multiple incoming offers may be pending at once. List all of them, verified senders first. Each is accepted or declined independently.
- Accepted images open heavily blurred in the live media surface for their request, whether channel or direct. The receiver uses **remove blur** to see full detail; the interface does not reveal the full-detail image before that action. Save is offered only after the blur is removed. Dismissing either state removes the in-app copy. The blur is presentation-only, not an access-control boundary.
- An accepted direct session survives navigation between landing and channels.
- No wall, gallery, or persistent in-app collection.
- Transfer over the authenticated WebRTC connection. Acknowledge per direction.
- A failure for one recipient does not block another.

### Audio

- Pairwise only. A request is made to one being at a time.
- A request can be started from a verified online being's panel or a channel participant row. Direct voice needs no active channel or `GOING`.
- Only between beings who have verified each other locally.
- Receiver must accept and grant microphone permission.
- A conversation has no time limit by default. `AUDIO_LIMIT_MS` is `null`; a local duration setting can cap future conversations without renegotiating the call.
- Unlimited reconnections.
- Gentle pink progress bar only while a duration cap applies, no numbers. Uncapped calls show no bar.
- Request copy and the live panel show `no time limit` when uncapped and the configured duration otherwise.
- Mute and end controls. Either side can end early.
- Live only. Never record, transcribe, buffer, or upload.
- Ends at the configured cap, when either side ends it, or on disconnect.
- No audio bytes pass through relays.

### Circles

- A circle is only a pinned rendezvous ID with an optional local label.
- The label is local and never shared.
- No separate membership, sync, event type, stats, or authority.

### Verification

- Per-being 8-word sequence, derived from the public key.
- Compare out of band. Mark verified locally.
- A verified being can carry a local, per-mask nickname. It is never shared, never replaces the word or emoji identity, and is edited from the verification panel.
- No pairwise comparison code.
- Verified beings sort first in online and time-grouped lists.
- Offline verified beings remain visible with offline state.

### Scope and archive

- Archive the old photo wall, voice notes, possession inventory, circle stats, leaderboard, prompts, plans, and reusable-package surface.
- Move their source and tests to `archive/`. Remove them from `src/`, the build, and the active test suite.
- Do not delete them. `archive/` is reference only.
- Keep reusable visual assets, fonts, and design language. Reuse the current visual style.
- Update `README.md` so it describes only the new RDZ app.

## Best-guess implementation decisions

These are decisions the spec does not fully answer. Implement them, keep them in `docs/internet/IMPLEMENTATION_DECISIONS.md`, and revise only if they break the spec or tests.

1. **Public-key distribution:** every signed envelope includes the author's public key. The being ID is derived from it. Receivers verify the signature, derive the ID, and cache the key. This avoids a separate key-discovery protocol.
2. **Word list:** reuse the BIP-39 English 2048-word list already present in the repository. Remove any old pairwise-code usage.
3. **Emoji list:** a fixed, versioned list of 256 common Unicode emoji with stable codepoints. Avoid skin tones, flags, and ZWJ sequences for rendering consistency.
4. **Short display:** start at 4 words or 6 emoji; extend one symbol at a time until unique in the current view.
5. **Search:** case-insensitive substring match over the word sequence; exact substring match over emoji; both being and rendezvous search use the same rule.
6. **Time:** store Unix milliseconds UTC. Normalize seconds to `00`. Display `HH:mm` in the viewer's local timezone. Show a day marker only when not today.
7. **GOING display grouping:** group by channel + local `HH:mm`; dedupe identical being + channel + minute. Keep the newest signed claim if duplicates conflict.
8. **Incoming offer order:** verified senders first, then unverified, then by receipt time ascending.
9. **Image limits:** one image per offer; 25 MiB maximum; reject non-image MIME types and oversized files before offering.
10. **Audio UI:** progress bar only, gentle pink, no numeric countdown. End button and mute button always visible.
11. **Dedup cache TTL:** `PING` 10 minutes; `GOING` until scheduled + 3 minutes + 5-minute margin; `SIGNAL` 2 minutes.
12. **Seed implementation:** implemented with the maintained `werift` Node WebRTC library. The WebSocket carries only the bootstrap SDP/ICE exchange and a signed data-channel identity challenge.
13. **Peer registry persistence:** IndexedDB, pruned when peers have been unreachable for 24 hours.
14. **Connection retries:** exponential backoff with jitter; do not retry an unverified channel `SIGNAL`.
15. **Tests:** Vitest for unit/integration, Playwright for E2E. Use fake timers for presence, `T + 3`, and relay expiry. Use multiple browser contexts for WebRTC.
16. **Archive path:** `archive/` at the repository root, with a short README explaining that it is not built or tested.

## Execution plan

Work in this order and keep the build green as often as practical:

1. **Archive**
   - Move old deferred-feature code and tests to `archive/`.
   - Remove archived code from `src/`, `package.json` exports, `vite.lib.config.ts`, `tsconfig.lib.json`, and the active test graph.
   - Keep the visual assets, fonts, and current design language.
   - Update imports so the app still builds after each move.

2. **Core protocol and identity**
   - P-256 identity, IndexedDB store, being ID derivation.
   - 88-bit IDs, word/emoji encoding, display disambiguation.
   - Signed envelope format, canonical encoding, dedup hash.
   - `PING`, `GOING`, `SIGNAL` types and validation; signed relay receipts on `PING`, `GOING`, and `MMMM`.
   - Floors: bounded clock-skew `created-at`, expiry, signature verification.

3. **Relay, presence, and rendezvous state**
   - Flood-once relay, replay on new peer, dedup cache, purge.
   - Online list, verified-first ordering.
   - Channel aggregation by `HH:mm`, `T + 3` announcement expiry.
   - Search/filter.

4. **Seed peer**
   - In-memory peer with an ephemeral being identity and no media.
   - Appears as `seed: <domain>`, declares itself untrustable, and is never verified or pinned.
   - Relay and replay `PING`, `GOING`, `SIGNAL`, `MMMM`; append receipts to `PING`, `GOING`, and `MMMM`; never joins a game.
   - HTTPS bootstrap SDP/ICE exchange, then WebRTC.
   - Optional seed configuration and default seed address.
   - Tests proving the network works with the seed removed.

5. **Peer graph**
   - WebRTC data channels, offer/answer/ICE routing.
   - 100 unverified connection cap, verified exceptions.
   - 20% refresh every 5 minutes with jitter and transfer-safe deferral.
   - Peer registry and random candidate selection.
   - Google STUN; no TURN requirement; honest unreachability.

6. **Verification and authorization**
   - Per-being 8-word verification, local persistence.
   - Verified-first sorting.
   - Channel `SIGNAL` authorization: verified creator, recipient in channel or with active `GOING`, or a direct request from a verified creator; mutual verification.
   - Ignore unverified requests; seed exempt.

7. **UI**
   - Reuse current visual language.
   - Landing: online beings + channels, verified-being direct media actions, pending-request count and list.
   - Channel: time-grouped beings, presence, `send photo`, `open voice`, incoming offer list, audio bar, verification.
   - Incoming request surface: top toast on every screen, pending count, origin labels for direct and pinned circles, accept/decline from the list.
   - Image flow: file pick, reuse last, one outgoing at a time, receiver consent, size-only offer, display, save, dismiss deletes.
   - Audio flow: request, consent, pink bar only when a cap applies, mute/end, unlimited restarts.
   - Circles: pinned IDs and local labels.
   - Connection: the live status opens a panel with an on-demand public IPv4/IPv6 check. It never runs automatically, keeps results in memory only, and never shows peer, local, SDP, or ICE addresses; the traffic view stays IP-free.
   - No wall, gallery, or persistent image surface.

8. **Tests**
   - Unit: crypto, IDs, encoding, display collisions, signatures, message validation, expiry, dedup, relay, aggregation, search, authorization.
   - Integration: multi-peer relay, seed replay, presence expiry, `GOING` expiry, verification gate, image consent/ACK, audio request/consent.
   - E2E: landing, set channel, join, verify, direct photo and voice from a verified being, pending-request toast/count/list with pinned-circle origin, send image, accept/decline, save/dismiss, audio accept/decline, seed-offline operation, `T + 3` announcement removal, channel screen persistence.
   - Archive old tests instead of leaving them failing.

9. **Docs and deployment**
   - Update `README.md` to the new product.
   - Update `package.json`, scripts, metadata, and deployment notes.
   - Document the default seed and how to run with no seed.
   - Keep `docs/internet/SPEC.md` canonical; update it when a decision changes behavior.

## Implementation status — local being bans

Specified by US-25 and FR-28. Not implemented yet.

- [x] **Store and schema.** Add a browser-level `bans` IndexedDB object store in the `rdz` database: `{ humanId, publicKey, bannedAt }`, keyed by `humanId`, with a key-binding check. Bump the database version in `onupgradeneeded` without disturbing masks, verifications, pins, registry, counters, or messages. Cap at 1,024 with a visible refusal at the bound. Load at startup and keep an in-memory `Set` for O(1) checks. Missing stores migrate to empty. Broadcast changes across open tabs and re-read before render if a broadcast is missed.
- [x] **Mesh gate.** After signature and author-key verification, drop envelopes whose author is banned and `SIGNAL` envelopes whose target is banned. Ensure dropped traffic is not cached, relayed, replayed, counted, stored, or rendered. Do not relay banned `PING`, `GOING`, `SIGNAL`, or `MMMM`.
- [x] **Peer lifecycle.** Never offer a direct mesh connection to a banned being; refuse inbound offers. Close an existing data or media connection and cancel image/audio transfers. Do not reconnect through the seed or another peer.
- [x] **Base state and UI.** Remove banned beings from presence, the board, channels, search, request lists, toasts, and being panels. Add **ban being** to the being panel with confirmation and a bottom notice. Add a **banned beings** list with full IDs, ban dates, and **unban** to the masks/safety surface. Explain that the ban is local, silent, not a report, and bypassable by a new mask.
- [x] **Verification and nicknames.** Make the ban override verification and nickname display without deleting either record. Restore both on unban. Reject verify and nickname actions for a banned being.
- [x] **MMMM.** Exclude banned beings from room discovery, capacity, rosters, starters, seals, reveals, scores, audio, and witness chains. Remove them from the live roster and current round but keep the banner in the room; if fewer than 2 remain, let the normal abandoned/dead-room rules apply. Ignore a banned joiner and let FR-4 split rather than auto-leave. Keep historical records unchanged. Drop targeted record traffic addressed to a banned being in the game layer.
- [x] **Seed exemption.** Exempt the connected seed by connection role, including its rotating being ID. Do not offer a ban action for the seed label.
- [x] **Tests.** Shipped: mesh unit tests for banned-author and banned-target drops; base E2E for ban, disappearance, one-way visibility, and unban; MMMM E2E for stay-on-ban and unban list. Remaining automation: IndexedDB store CRUD/cap, reload and mask-switch persistence, and second-tab propagation.
- [x] **Docs.** Keep `docs/internet/SPEC.md` and `docs/mmmm/SPEC.md` canonical, log implementation choices in the decisions files, and update the status line in this brief when complete.

## Definition of done

- `npm run build` passes.
- `npm test` passes.
- `npm run test:e2e` passes, with the required browser installed.
- The app runs against the default seed and with the seed disabled.
- All current spec scenarios have automated coverage.
- No archived feature is part of the build or active tests.
- `docs/internet/IMPLEMENTATION_DECISIONS.md` reflects every decision made where the spec was silent.
- `README.md` no longer promises old or deferred behavior.

## Autonomy rules

- Do not stop to ask the user for decisions the spec or this brief can answer. Make the best guess and log it.
- Never delete old code or tests. Archive them.
- Keep the canonical spec authoritative. If implementation requires a behavior change, update the spec and log the reason.
- Prefer small, verifiable steps. Run the relevant tests after each phase.
- Use `/tmp/opencode` for temporary files.
- Do not rewrite git history or force-push.
- Continue through failures and fix them until the definition of done is met.
