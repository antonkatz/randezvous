# MMMM Implementation Decisions

Decisions made where `docs/mmmm/SPEC.md` is silent or incomplete. Append new entries; do
not rewrite history without a reason.

## 2026-12-02 — Repository split and game scaffold

1. **Two products, one origin.** The internet base lives at `/internet/` and in
   `src/internet/`. MMMM lives at `/mmmm/` and in `src/mmmm/`. The site root is a small
   product directory that links to both.
2. **Shared browser identity.** Both products use the same origin, IndexedDB database
   (`rdz`), active mask, and P-256 identity. The storage name stays `rdz` so existing masks,
   verification records, pins, and relay counters keep working after the URL move.
3. **Vite multi-page build.** `index.html`, `internet/index.html`, and `mmmm/index.html`
   are separate Vite entries. The server maps each directory to its own `index.html` and
   never falls back from one product to another.
4. **Scaffold scope.** The first MMMM pass is an entry-point shell only. It has no mesh
   connection, room state, sealing, scoring, or game protocol. The design and rules are in
   `docs/mmmm/SPEC.md`.
5. **Shared visual language.** MMMM reuses the base fonts, paper, ink, orange accent, and
   InstantHero mark. Its own stylesheet is intentionally small so the game can grow without
   carrying the base app's 2,600-line UI stylesheet.
6. **No base imports from the game.** `src/internet/` must remain buildable and complete
   without `src/mmmm/`. The game may import base modules when gameplay is implemented.
7. **Version stamp.** The game shell reads the version from `package.json` at build time,
   exactly like the base. The version is not hardcoded in the page.
8. **Base envelope extension.** The spec reserves `type: "MMMM"` for game traffic. The base
   relay will carry it as opaque signed traffic and the base UI will ignore it. This is a
   future implementation requirement, not part of the scaffold.

## 2026-12-02 — Gameplay implementation

9. **Envelope body nesting.** MMMM uses the base envelope `type: "MMMM"` with payload
   `{ type: "MMMM", game: { kind: "room" | "roster" | ... } }`. The base validates only the
   outer shape and signature; `src/mmmm/protocol.ts` strictly validates the game body.
10. **Room defaults and bounds.** The implemented defaults are 4 players and 25 points.
    `maxPlayers` is 2–16 and `pointsTarget` is 1–1,000. Configuration is immutable for the
    room ID's lifetime.
11. **Round timing.** Think starts at 20 seconds, each distinct seal adds 10 seconds up to
    60 seconds, and a round ends immediately when every round-roster player has sealed.
    The implementer uses a 5-second reveal grace, a 5-second result pause, and a 10-second
    final pause. Reveals that arrive while a peer is still in its think phase are accepted
    and held until reveal; this avoids clock-skew rejecting a fast peer's valid reveal.
12. **Local retries.** A peer re-publishes its own seal and reveal envelope once per second
    during the relevant phase. Recipients deduplicate by envelope hash, so retries are safe
    and repair transient mesh delay without changing the signed content.
13. **Roster confirmation.** Each peer advertises itself plus every live peer that has a
    roster claim for the room. The confirmed roster is the largest set containing self whose
    members' latest claims all include every other member. Brute force is bounded by the
    16-player cap. Roster changes apply at round boundaries; a late joiner enters the next
    round at 0 and a leaver is treated as no-answer in the current round.
14. **Records.** A record body contains the room config, game ID, starting roster, every
    round's seals/reveals/scores, final totals, winner or draw, and the signed envelopes
    that prove the game. The record body is canonicalised with sorted arrays and sorted
    envelopes, and the digest is SHA-256 of that body. Normal target games therefore produce
    the same digest on every honest peer.
15. **Witness transport and verification.** Record traffic is targeted (`target` field)
    rather than broadcast to the whole room. A peer offers a record to one participant; the
    recipient either already has the same digest or requests chunked bodies, verifies every
    envelope and recomputes every commitment and score, then signs and forwards the merged
    offer to one not-yet-signed participant. A record body over 512 KiB is refused.
16. **Dead rooms.** A room becomes dead when it has had a game and its confirmed roster drops
    below 2. Death is stored in the same `mmmm` IndexedDB database under `deadRooms`, and the
    room is read-only from then on. A waiting room with 0–1 players is not dead.
17. **Force graph.** The MMMM landing page is a canvas simulation. Nodes come from live room
    announcements and local dead-room records. Edges are computed from the union of game
    records and the active game roster; a pair of rooms gets one visual link whose width and
    attraction grow with the shared participant count. A collision pass enforces the 5 CSS
    pixel edge gap.
18. **Auto-create dialog.** After a 3-second discovery window, if no open room is known, the
    create-room dialog opens once per landing load. Dismissing it leaves the persistent
    create-room action available. A room with no valid announcement, or one that is full or
    dead, does not suppress the dialog.
19. **Seed events.** The seed loads `MMMM_EVENTS_FILE` (default `events.json`) at startup and
    sends a display-only `mesh-events` snapshot over WebRTC after authentication and on a
    rate-limited request. The game accepts snapshots only from its connected seed and
    validates every event bound. Registration is stored locally in the `mmmm` database.
20. **Base relay.** The base seed caches and replays MMMM envelopes for fifteen minutes and
    never counts them in relay statistics. The base UI ignores MMMM. The game page uses its
    own mesh and requests events through the same connection.

## 2026-12-03 — MMMM is the landing page

21. **The site root lands on MMMM.** `/` redirects to `/mmmm/` with the query string
    intact, so the force-graph landing is the first view. `index.html` is a small
    client-side redirect entry for Vite development and preview, while the production
    server answers `/` with a 308. MMMM's canonical URL remains `/mmmm/`, and `/internet/`
    remains the base entry.

## 2026-12-03 — Optional room audio

22. **The room carries an immutable audio flag.** `room` payloads add `audio: boolean`,
    default `false` and chosen in the create-room dialog. Records and dead-room rows prefer
    `audio: false` when reading older stored records that predate the field.
23. **Audio is a separate opt-in WebRTC mesh.** `src/mmmm/audio.ts` creates one audio
    `RTCPeerConnection` per enabled pair, independent of the data mesh. Enabling requires a
    user gesture and microphone permission. The class starts disabled, attaches no remote
    audio and calls no `getUserMedia` until enabled. Disabling or leaving stops every track,
    closes every audio connection, and removes every remote audio element.
24. **Audio signalling is part of the MMMM envelope family.** `audio-state` broadcasts
    `enabled` and `muted`; `audio-signal` carries targeted SDP/ICE with a transfer ID. The
    lower canonical being ID offers, the higher answers. States heartbeat every five
    seconds and go stale after fifteen. Audio media never passes through the seed or the
    data-channel relay.
25. **Mute is a microphone action.** When audio is on, mute toggles the local audio track's
    `enabled` flag without renegotiating or leaving the channel, so the player keeps
    hearing everyone else. The mute control is hidden behind the enable action and cannot
    be used while audio is off.
26. **Audio is outside records and scoring.** Game records include the room's audio flag in
    their immutable configuration but never audio-state or audio-signal envelopes. No
    audio is recorded, transcribed, stored, or displayed.

## 2026-12-03 — MMMM counts as relayed traffic

22. **MMMM counts in relay totals.** MMMM envelopes now increment the base relay counters
    when a peer forwards them to at least one other peer, following the same
    distinct-envelope, deduplication, and day-bucket rules as `PING`, `GOING`, and
    `SIGNAL`. The base traffic log still does not list MMMM envelopes. This supersedes the
    "never counts them" clause in decision 20.

## 2026-12-03 — Dictionary-gated words

27. **Words must be dictionary entries.** A room pins a content-addressed dictionary and
    rejects any submission that is not an entry. This is a gameplay rule, not moderation:
    the list is fixed by the artifact and is never judged at play time. The rule removes
    keyboard mash and private spelling conventions from scoring.
28. **Room config gains `dictionary`.** `room`, room announcements, records, and dead-room
    rows carry the dictionary ID. The creator does not choose it; the room pins the
    client's current dictionary. A client without that artifact shows the room as
    unsupported and cannot join or verify. Adding the required field is a breaking
    protocol change, so implementation lands under a major version bump.
29. **Reference size.** Measured candidates: ENABLE is 172,823 words, 1.67 MiB raw,
    454 KiB gzip -9, and 370 KiB brotli. The larger dwyl `words_alpha` list is 370,105
    words, 4.04 MiB raw, and 1.05 MiB gzip. The smaller `popular.txt` list is 25,322 words,
    206 KiB raw, and 69 KiB gzip. The target is ENABLE-sized: about 1.7 MiB raw and
    450 KiB compressed, well under the spec's 8 MiB / 2 MiB cap. The popular list is the
    fallback if the long tail proves too obscure; it fits in about 70 KiB compressed. The
    first artifact is English (`en`). The final source and license must be confirmed
    before vendoring; ENABLE is the current candidate.
30. **Storage and lookup.** Ship the artifact as a static asset, gzip or brotli compressed,
    decompress with `DecompressionStream`, and keep one sorted newline-delimited string in
    memory. Membership is binary search; do not build a `Set` of 173k strings and do not
    stem. Entries are pre-normalized with the same NFKC and lowercase transform as
    submissions. Load lazily at first room join, but finish before the seal form enables.
31. **Artifact retention and updates.** The current artifact is bundled. The client caches
    verified artifacts in IndexedDB and retains artifacts referenced by stored records. A
    dictionary update is a new ID and never rewrites an existing room. An artifact is
    dropped only when no stored room announcement or record references it.
32. **Content policy.** Exclude proper nouns, abbreviations, entries containing digits, and
    possessives; include inflections. ENABLE has no apostrophe or hyphen entries, so
    contractions and hyphenated compounds are rejected unless a later artifact adds them.
    ENABLE also contains slurs and explicit sexual terms, so it is a validity list, not a
    safety-filtered list. Offensive entries are not filtered at runtime and the list makes
    no content-safety promise.
33. **Legacy records and dead rooms.** Records and dead-room rows written before the
    dictionary rule have no dictionary ID. They remain readable and display their stored
    words, but are not revalidated against a dictionary and cannot gain new witnesses under
    the dictionary rule.

## 2026-12-03 — Seed identity

34. **The seed has an ephemeral being identity.** The seed generates a fresh P-256 keypair
    per process and appears as a regular relay peer with a being ID. It is labelled
    `seed: <domain>`, declares itself untrustable, and is never verified or pinned; the
    being ID rotates on restart. It never joins a room, seals, reveals, scores, or witnesses
    a record. It may relay `MMMM` and serve cached envelopes, but it is not a game
    participant.

## 2026-12-03 — Local bans in the game

35. **The base ban list is the game's ban list.** Bans are browser-level, shared across
    masks, and read by MMMM through the base. The game adds no ban payload, no room rule,
    and no new envelope kind. A ban is never transmitted or learned from peers.
36. **Banning an active-room player leaves the room immediately.** The client removes the
    player from its view and returns to the landing page with a notice. This avoids a
    confirmed roster that still contains a banned being and avoids waiting out a room that
    can no longer converge from this client's side. The room remains live for everyone else.
37. **A banned joiner is ignored, not evicted.** If a banned being joins a room this client
    is already in, the client does not auto-leave, because that would let a ban trigger a
    kick by joining. It ignores the being and lets the existing split rules handle the
    roster. Other players may still play with them.
38. **Records are evidence, not editable state.** A ban does not rewrite an existing record
    or its signatures. Records created after the ban never include the banned being, and a
    banned witness signature is not counted as corroboration for this client.
39. **Ban UI surfaces.** The being panel and room player rows offer **ban being** with the
    base confirmation. The banned-beings list and unban action live in the base's local
    safety surface, not in a room. A ban made in a room and a ban made from the base share
    one list and take effect immediately in both products.

## 2026-12-03 — Direct path family

40. **Room peers and the seed show the selected path family.** A direct room peer's player
    row and the seed note may show `v4`, `v6`, or `hidden`, using the base's selected-pair
    diagnostic. `hidden` is expected for mDNS and peer-reflexive candidates. The game never
    shows addresses, ports, hostnames, SDP, or candidate bodies. The label is session-only,
    best effort, and does not affect scoring, records, audio, trust, or relay behaviour.

## 2026-12-03 — Relay-connected room presence

41. **A fresh roster claim proves room presence.** FR-4's "connected to the room" includes
    beings reached through any connected relay peer, including the seed, not only an open
    direct data channel. Roster claims travel flood-once through the mesh and are refreshed
    every two seconds; a claim received within `ROSTER_LIVE_MS` (eight seconds, four missed
    heartbeats) keeps its author in the local live set. Local receipt time is used so
    ordinary clock skew cannot make a live peer look stale. A being must also have been
    heard for at least one roster interval without a gap and after this client joined the
    room, so a cache replay of a departed peer's old claims cannot look live. Direct links
    are still attempted and preferred for latency and audio, but a NAT-blocked pair that can
    both reach a common relay peer can confirm, start, and play a game through relayed
    `MMMM` envelopes. The seed is the usual common peer, but any connected MMMM peer can
    fill that role. Mutually fresh claims still prove that traffic reached each peer in both
    directions. A peer that leaves stops refreshing and drops out of the live set after the
    window.

## 2026-12-05 — Envelope payload discriminant

42. **The envelope payload uses `type`; the game body keeps `kind`.** MMMM envelopes now carry
    `{ type: "MMMM", game: { kind: "room" | "roster" | ... } }`. The outer envelope and its
    payload both use `type` and must match. Game messages continue to use `kind` because they
    discriminate the game body, not the envelope family. This is the product 2.4.0 wire
    break described in the base decisions; the envelope `v` field stays `1`. Records made
    with `payload.kind` remain readable as local history but cannot gain new witnesses under
    the current verifier.

## 2026-12-06 — Per-being connection path

43. **Every other being shows a direct or relay connection path.** Base being rows and MMMM
    room player rows label a being `direct` when this browser has an open direct WebRTC data
    channel to it, otherwise `relay` when the being is online or confirmed through relayed
    presence or roster claims. The local mask row carries no network path label because it is
    not a peer connection. Direct rows keep the coarse `v4`, `v6`, or `hidden` path family
    when the selected pair is known. Relay detection is a session-only diagnostic: it says
    that an inbound message was relayed, and receipted messages may name the hops under
    decision 44. It never affects scoring, records, audio, trust, or routing.

## 2026-12-06 — Signed relay receipts in the game

44. **Room player rows use signed receipts on existing game messages.** A player without a
    direct data channel shows `relay` until a receipted `MMMM` message from that player
    arrives, then shows up to three hops with a `+N` expansion and the full shortest-first
    list. `PING`, `GOING`, and `MMMM` carry receipts; `SIGNAL` does not. The seed is an
    ordinary hop. Receipts are stripped from game envelopes before they enter a record, so
    different observed paths cannot change a record digest. The game adds no new envelope
    type and no score, audio, or ban rule for paths.
