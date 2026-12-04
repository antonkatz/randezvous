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
   `{ kind: "MMMM", game: { kind: "room" | "roster" | ... } }`. The base validates only the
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
