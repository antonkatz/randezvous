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
16. **Dead rooms.** A room with no live members is dead, even if it never had a game. A room
    that has had a game also dies when its confirmed roster drops below 2. Game death is
    stored in the same `mmmm` IndexedDB database under `deadRooms`, and the room is read-only
    from then on. A waiting room with one player is not dead.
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

## 2026-12-06 — Automatic rooms and full-room splitting

45. **Automatic entry replaces the automatic create dialog.** After the three-second
    discovery window, a client with no active room joins the open room with the fewest live
    mutually confirming claimants. Ties go to the lower canonical room ID. Rooms with zero
    live claimants are ignored, which keeps cached or retired announcements from capturing
    new players. If no room qualifies, the client creates and joins a five-player room with
    the default 25-point target and audio off. The attempt happens once per landing load;
    manual join/create consumes it, and an explicit leave returns to the graph without an
    immediate re-entry. Manual join and create actions stay in place.
46. **New rooms use odd capacities from five to fifteen.** The app validates new room
    limits; the wire parser still accepts 2–16 so older rooms remain playable. This keeps
    every new full room splittable and every child limit odd. The 16-player roster ceiling
    means a 15-player parent cannot produce a legal 17-player child and therefore rematches
    instead of splitting.
47. **A full-room split is deterministic and needs no new envelope.** The confirmed roster
    is sorted by code unit and divided floor/ceil: 5 becomes 2+3 and 7 becomes 3+4. The
    first child receives the lower IDs, the second gets the extra player. Both children keep
    the parent's points target, audio flag, and dictionary and gain two capacity slots.
    Child IDs are the first 88 bits of SHA-256 over `mmmm-room-split:v1`, the parent room ID,
    and the child index. Every peer therefore computes the same rooms. Each player announces
    and joins its assigned child through the ordinary `room` payload.
48. **The parent of a split becomes dead.** After the 10-second final board, the client
    marks the full parent dead, saves its record, announces its child, and joins it. The
    parent is read-only and cannot be joined or auto-selected. If the room is no longer full
    at the end of the final pause, or the child capacity would exceed 16, the normal rematch
    or death rule applies instead.

## 2026-12-06 — World Map

49. **The force graph becomes the World Map.** The landing is an endless, pannable canvas.
    Beings are constant-radius green-blue circles; rooms are large circles that contain
    their confirmed players. The camera starts on this client and a recenter control returns
    to it. Wheel and pinch zoom are supported. The old room-to-room links are gone.
50. **World history is derived, never stored.** Pair weight is the sum, across local records
    and matching rounds, of both players' stored points earned from that match. Scoring rows
    are split across matched partners, so a future scoring formula still works. A round or
    game is counted once by room and game ID. Line width, opacity, and spring strength share
    that weight and are log-scaled.
51. **The population is local and presence-scoped.** The map draws self, every being in the
    base five-minute presence window, confirmed members of live rooms, and participants in
    local records. Online strangers with no history are isolated dots. Offline beings come
    only from records. The seed and beings that declare themselves untrustable are excluded.
    Online means self, fresh `PING` presence, or live room membership.
52. **Rooms trap confirmed members and transmit external pulls.** A live room's confirmed
    roster stays inside its rim until members leave or the room dies. Outsiders collide with
    the outside of the rim and cannot pass through. Link forces between a member and an
    outsider also push the room, so occupants can pull it in different directions. A room
    with no members is dead and disappears from the canvas; a dead room never returns. Its
    concluded games remain visible through record-backed beings and links.
53. **The map settles without freezing.** A very slow ambient drift keeps the world alive.
    The animation pauses while the tab is hidden. The map stays visible and animating beside
    an active room, so entering a room never collapses the canvas. Reduced-motion preferences
    stop drift and blinking and settle the layout.
54. **Being cards are full local views.** Clicking a being on the canvas or in a room player
    list opens a card with online state, full identity words, current room, local game and
    match totals, and the local records that include that being. The room list remains the
    semantic path to rooms. No wire format, record, or stored row changes.
55. **The room is a panel beside the persistent world map.** While a room is active, the map
    keeps its full canvas and the room opens in a scrollable side panel (a stacked panel on
    a phone). The map's **create a room** and room nodes remain live: creating or joining
    another room leaves the current room through the ordinary leave-and-join path, and an
    explicit **leave room** closes the panel, returns to the open map, and does not
    auto-enter another room. A compact **switch room** list inside the room panel gives the
    keyboard and screen-reader path to the same actions. The panel keeps its scroll position
    across game renders.

## 2026-12-06 — Round reveal, next-round timing, and history

56. **The reveal window is a single five-second phase with a visible round history.** The
    spec now defines one 5-second reveal-and-result window that starts when the think phase
    ends. Reveals verify and appear as they arrive; the next round starts when the window
    closes, and a player without a valid reveal scores 0. Completed rounds move down into a
    newest-first history for the current game, separated and labelled by round, reset when a
    new game starts, and kept visible through the final board. This supersedes decision 11's
    separate 5-second reveal grace and 5-second result pause. A peer that receives the next
    `round-start` before its own reveal window closes scores the current round before
    applying it, so a faster peer cannot skip a completed round from totals or history.
57. **The map dock and the room panel split the viewport on small screens.** While a room is
    open, the game shell fills `100svh` and the room panel owns vertical scrolling, so page
    scroll cannot carry the canvas away. Upright phones get a pinned map dock of roughly one
    third of the viewport with the room below it; short landscape viewports put the map in a
    left rail instead. The dock shortens while an on-screen keyboard is open but never
    drops below a usable strip. Compact dock canvases omit room detail text to keep labels
    readable. This refines decision 55 and supersedes decision 53's pause on entering a room;
    the map still pauses for reduced motion and a hidden tab. Decision 97 replaces the in-room
    map dock with a room-only narrow layout.

## 2026-12-06 — Word display and record evidence hardening

58. **Word normalization is bounded before NFKC.** `normalizeWord` rejects input longer than
    256 UTF-16 units before normalizing. This is deliberately generous: 32 decomposed Hangul
    syllables need 96 units, and other composition sequences fit well inside the bound. The
    existing 32-code-point cap still decides validity. The 200 KB envelope cap no longer
    forces NFKC work on an oversized reveal.
59. **Invisible and enclosing marks are rejected.** After the character allowlist,
    `normalizeWord` rejects `Default_Ignorable_Code_Point` and `Me` (enclosing mark). That
    removes variation selectors, combining grapheme joiners, enclosing circles, and the
    keycap sequence that previously rendered as an emoji. Right-to-left letters remain valid;
    display isolation handles them.
60. **Word surfaces are bidirectional-isolated and wrap.** Live reveal words, result group
    words, and record transcript words are wrapped in `<bdi>`, with `unicode-bidi: isolate`
    made explicit. `.mmmm-group-word` and record transcript lines use
    `overflow-wrap: anywhere`, so a 32-code-point token cannot widen the panel.
61. **Record bodies are checked against signed evidence.** `verifyRecordBody` verifies every
    envelope first, indexes signed seals and reveals by round, and then requires each body
    seal/reveal to match a signed counterpart when that round has evidence. Every signed
    seal/reveal present must also appear in the body. Body words are re-normalized even for
    rounds whose envelopes were pruned. Duplicate round numbers, seals, and reveals are
    rejected. Rounds with no retained envelopes still verify their canonical words and score
    math, which keeps pruned legacy records readable.
62. **Regression coverage.** Unit tests cover bidi controls, zero-width characters,
    variation selectors, enclosing marks, keycaps, markup-shaped input, preserved RTL words,
    decomposed Hangul, combining-mark spam, and the oversized input bound. Record tests cover
    canonical words, rewritten seals/reveals, and duplicate rounds. The group MMMM E2E suite
    asserts `<bdi>` isolation and `overflow-wrap: anywhere` on a revealed RTL word.

## 2026-12-06 — Minimum round participation and timeout

63. **A round waits for a second word and times out the game after five minutes.** The think
    phase does not end with fewer than two valid seals. If the normal clock expires with 0 or
    1 seals, the phase stays open; a second seal ends it immediately without restarting or
    extending the expired deadline. If the round still has fewer than two seals five minutes
    after its canonical round start, the game ends as abandoned. Every client leaves the
    room, returns to the world map, suppresses automatic entry, and marks the room dead with
    its records. The timeout is recorded as an abandonment; it adds no envelope kind or wire
    reason.

## 2026-12-06 — Lone-room consolidation

64. **Lone rooms move toward a stable room-ID anchor.** A waiting room that has had exactly
    one confirmed player for 8 seconds looks for company. It prefers an open room with 2+
    fresh live participants, choosing the fewest players and then the lower room ID; a room
    with 2+ players has no lone occupant to move back. If every other target is lone, the
    lowest-ID lone room stays and only higher-ID lone rooms move to it. This makes solo moves
    one-way in room-ID order, so two lone clients cannot swap rooms even when their roster
    views arrive at different times. A 4-second freshness check on every target roster keeps
    a departed player's 8-second claim from making a lone room look busy, and a failed target
    is retried after 5 seconds without a join error. The move uses the ordinary leave-and-join
    path and adds no envelope kind.
65. **The lowest being ID is not the initiator.** Making the lowest being initiate would work
    only while every client has the same view: a client that has not yet seen the lower being
    can still move, and an initiator that leaves also removes the anchor. The room ID is
    immutable and already orders automatic joins, so it is the anchor. Being IDs remain the
    starter order for game and round starts, where the fallback delays already handle a
    missing or slow starter.

## 2026-12-06 — First-visit welcome

66. **A local welcome explains the game before automatic entry.** A first visit opens a
    dismissible splash over the world map with a short explanation, two live-game examples
    from YouTube Shorts, and the round flow. The splash pauses automatic room entry until it
    is dismissed so the game clock cannot run behind an unread screen. Dismissing it writes
    `mmmm-welcome-seen-v1` to local storage; later loads go straight to the map. A **how it
    works** action in the top bar reopens the same splash. The Shorts show only a local
    poster until the player clicks one, then load a `youtube-nocookie.com` iframe with
    autoplay. The Content Security Policy allows poster images from `i.ytimg.com` and frames
    from `youtube-nocookie.com` and `youtube.com`; every other origin stays excluded. The
    splash adds no envelope, record, room, or storage row and has no effect on gameplay,
    scoring, or trust.

## 2026-12-06 — Being labels, visible history, and the target race

67. **Player-facing copy says beings, not minds.** The room scoreboard heading, sealed count,
    result groups, waiting copy, timeout notice, and hero tagline use **being/beings**, the
    base's identity term. The scoreboard subtitle explains that one being is one browser
    identity. The product name **Massively Multiplayer Mind Meld** and its `MMMM` wordmark
    keep their name.
68. **The round history exists from the first round.** The history panel is rendered for
    every live game, including an empty or single-round game. The current round sits at the
    top as a dashed entry with its phase and sealed count; completed rounds follow newest
    first. During a short result phase the just-finished round is no longer sliced out of
    the list, so history does not blink out when a round completes. The list is a labelled
    `<ol>` so assistive technology reads it as rounds, not decorative text.
69. **The target is part of the scoreboard.** A large card above the being rows reads
    **points to win**, and every row shows `score / target`. The final board repeats the
    target and the same denominators. This makes the distance to a win visible without
    reading the room subtitle.
70. **A received game end cannot erase the round it ends.** The starter can publish
    `game-end` before a slower peer has closed its own reveal window. The receiving peer now
    holds the signed end as pending, finishes the local round first, and only then applies
    the final scores and phase. If the game end arrives during the think phase with two
    seals, the round is closed first and the local reveal gets a short echo window. A
    duplicate end or an end before any round still falls through to the direct final board,
    so no game hangs.
71. **The standings and history share a row.** On a wide room panel the being scoreboard and
    round history are two columns in one `.mmmm-game-meta` grid; the grid collapses to one
    column on narrower panels and phones, where history stays below the word field as
    specified. The room panel can grow to 38rem before the 1180px breakpoint returns it to
    its previous 29rem ceiling. The map keeps its share of the viewport.

## 2026-12-06 — A ban stays in the room

72. **A ban no longer ejects the banner from the room.** This supersedes decision 36.
    Banning a room-mate removes them from the live roster and the current round, drops their
    seal and reveal, and recomputes the round. The banner stays in the room. If at least 2
    confirmed players remain, play continues and the next round excludes the banned player.
    If fewer remain, the normal abandoned/dead-room rules apply and the room stays visible as
    a dead record. A ban never returns the banner to the world map. The room may still split
    under the normal full-room rules when a game ends.
73. **Round history sits above the being list.** This supersedes decision 71's side-by-side
    layout. The game meta section is one vertical stack: round history first, then the being
    scoreboard. The history keeps its own scroll area, so a long game does not push the
    scoreboard down indefinitely. The being list gains a top divider but keeps its target
    card and score denominators. The room panel width and the map split are unchanged.

## 2026-12-06 — Round history folds older rounds

74. **Only the two most recent rounds stay unfolded.** The in-progress round still sits at
    the top as a dashed entry, and the two most recent completed rounds follow it newest
    first. Any older completed rounds move into a native `<details>` control below them,
    labelled with their count (for example, **3 earlier rounds**). The control starts
    collapsed with each game and remembers its state across live re-renders, so a ticking
    clock or incoming reveal cannot snap the list shut. The visible rounds stay in their own
    ordered list, with the details element directly below it so the expand control is always
    in view instead of hidden inside a scrolled history. The older rounds are another ordered
    list. This retires decision 73's inner history scroll: folding bounds the panel, and the
    room view remains the single scrolling surface. Expanding or collapsing the control
    neither steals focus nor scrolls the visible rounds.

## 2026-12-06 — Clearer held-round copy

75. **The held-round label names the missing seal, not a being.** A round held open after
    its clock expires reads **waiting for a second seal**. The previous copy, **waiting for
    one more being**, could read as if a third being had to join, and it undercounted when
    no one had sealed (two were missing, not one). The rule is unchanged: two valid seals
    close the round immediately, and the game ends if the second seal does not arrive within
    five minutes.

## 2026-12-06 — Fifteen-point default and doubling split targets

76. **A new room starts at fifteen points, and every growth step doubles the target.** The
    default room is still five players and audio off, but `pointsTarget` now defaults to 15
    instead of 25. When a full room splits, its children gain two capacity slots and double
    the parent's target: the default ladder is 5 at 15, 7 at 30, 9 at 60, 11 at 120, 13 at
    240, and 15 at 480. `splitRoomConfig` applies the doubling from the parent's actual
    target, so a custom-target room scales from its own value rather than a fixed capacity
    table. The 1,000-point protocol ceiling caps the result. The create form also follows the
    same ladder when the player changes capacity, but stops following it as soon as the
    creator types a custom target. This supersedes decision 10's 25-point default and
    decision 47's split rule that kept the parent target unchanged.

## 2026-12-06 — Durable round receipts

77. **A completed round is saved before the game ends.** `computeResult` writes a
    `RoundReceipt` to IndexedDB immediately, keyed by room, game, and round. The receipt
    carries the same roster, seals, reveals, and scores as the eventual `RoundRecord`. The
    store is capped at 128 MiB and 65,536 rows of serialized receipts, evicting the oldest
    `endedAt` first. A final game record no longer has to arrive for a completed round to
    survive an early end, timeout, reload, or record trimming.
78. **World history merges records and receipts without double counting.** `buildWorldHistory`
    takes final game records plus round receipts. A final record wins for a game's metadata
    and totals; receipts fill in rounds the record does not contain. Games and rounds are
    keyed by room, game, and round, so a later record supersedes the receipts that built the
    same history. Saving or receiving a final record backfills any missing receipts, and
    startup backfills receipts for older local records. Closeness remains derived; only the
    completed-round evidence is stored. This supersedes decision 50's "world history is
    derived, never stored" for the round evidence itself.
79. **Receipts are local-only for now.** No envelope kind, offer, fetch, or seed-side index is
    added. Sharing receipts so another peer can rebuild the same closeness is tracked as C1
    in `ISSUES.md`; until then, the world map remains local and incomplete by axiom.
80. **The MMMM caches use a 128 MiB budget at every peer.** The seed's opaque game cache
    holds at most 128 MiB and 65,536 envelopes, evicting the oldest first. Each browser keeps
    at most 128 MiB and 65,536 game records, evicting the oldest `endedAt` first, and at most
    128 MiB and 65,536 completed-round receipts, also evicting the oldest `endedAt` first.
    The general PING/GOING forwarding cache remains 1,024 envelopes and 4 MiB. This buys
    reconnect and replay headroom without giving the seed an index, parser, or authoritative
    game state.

## 2026-12-06 — A reload rejoins the room and live game

80. **A reload resumes the remembered room before automatic entry.** The active mask writes
    its joined room ID to browser-local storage (`mmmm-active-room-v1`) whenever `joinRoom`
    succeeds. A load waits up to six seconds for that announcement, then rejoins it even if
    automatic entry would choose another room, including a full room whose roster still
    lists this being. A room with no live claimant is only resumed when its announcement is
    at most two refresh intervals old, which resumes a solo room across a refresh without
    reviving a room that has been empty for longer. An explicit leave, room death, a failed
    resume, a room that filled without this being's seat, or a stale or unreachable
    announcement clears both the room memory and the saved seal. The room memory is keyed to
    the mask and is never announced.
81. **Game traffic that arrives during the resume is not dropped.** The seed replays the room
    announcement before cached game envelopes, but the tick that used to join a room could
    run after those envelopes. A saved-room announcement now joins immediately from the
    announcement handler, and a saved-room game envelope retries the join before it checks
    the active room. Joining starts a two-second sync window in which the local game clock,
    game starts, round timeouts, and abandonment do not run. The roster gets up to the
    eight-second liveness window to confirm before a restored game can be read as dead.
82. **A resume rebuilds the game from signed traffic.** The cached `game-start` and
    `round-start` envelopes replay in order and rebuild players, totals, history, and the
    current phase. A later `round-start` finalizes any unrecorded previous round first, even
    when the local client is still in its think phase; a round with fewer than two local
    seals is left unscored rather than inventing evidence. If the original `game-start` has
    aged out of the relay cache, a `round-start` is adopted only when fresh live claims name
    the same game ID. A rejoining client never starts a second game while fresh claims name
    an existing one, never times out a round that started before it rejoined, and moves from
    a finished game to a newer `game-start` when the room already rematched.
83. **A seal survives a refresh in the same tab.** `sealWord` writes the word, nonce, and
    commitment to `sessionStorage` (`mmmm-active-seal-v1`) for the current room, game, and
    round. `handleRoundStart` restores it only when all four identifiers match, republishes
    the same commitment if the original seal envelope is no longer replayed, and lets the
    ordinary reveal path publish when the round closes. The word never leaves the browser
    before the reveal. The saved seal is cleared when the round is scored, the game ends, the
    room is left or dies, or a different room is joined. If the seal is present but its
    local reveal is gone, the round shows **sealed** with a plain-language explanation
    instead of offering a replacement word that could not score.
84. **`?noauto` is a test-only load control.** It skips automatic room entry so a multiplayer
    E2E setup can create and join one specific room without automatic placement racing the
    manual join. It adds no wire or storage state, does not disable a saved-room resume, and
    changes nothing when the parameter is absent.
85. **MMMM stops cleanly when the page goes away.** `main.ts` listens for a non-persisted
    `pagehide` and calls `MmmmApp.stop()`, which clears timers and closes the mesh, audio
    tracks, relay identity, and local map animation. A closed or reloaded tab therefore stops
    refreshing its roster claims and drops its WebRTC peers immediately instead of leaving
    them to time out. The handler does not stop a page restored from the back/forward cache.
86. **A game room waits ten seconds before a roster drop kills it.** A roster claim keeps its
    author live for eight seconds, and a browser reload can take a moment longer under load.
    When a game room's confirmed roster falls below two, `updateRoster` records the first
    time and marks the room dead only after `ROOM_DROP_GRACE_MS` (ten seconds) unless a
    second peer reconfirms first. A waiting room with one player is still not dead, and the
    five-minute round timeout still ends an abandoned game. The ten-second grace gives a
    reloading peer up to eighteen seconds from its last claim to return without losing the
    room. Decision 88 replaces this timer with a thirty-second per-player exit grace.

## 2026-12-09 — The room panel drops its switcher

87. **A room has no in-panel switch-room list.** The open-rooms list in the map sidebar is the
    path to another room; the room panel shows only the current room. Joining another room
    still goes through the map's room rows, create-a-room control, and room nodes. No wire
    format, record, or stored row changes.

## 2026-12-09 — A lost game seat waits thirty seconds

88. **A lost game seat gets a thirty-second exit grace.** When a being in the current game
    drops out of the live roster, `updateRoster` records its last claim receipt in
    `ActiveRoomState.absentSince` and keeps it in the game's effective roster for
    `GAME_EXIT_GRACE_MS` (thirty seconds). The next `round-start`, the below-two abandonment
    check, and the final board use that effective roster, so a bad connection can rejoin and
    keep playing without losing the round. The grace never adds a being that was not already
    in the game, never exceeds the room's capacity, and never suppresses room death after it
    expires. A live peer that is merely unconfirmed also keeps its seat for the same window.
    This supersedes decision 86's ten-second room-drop timer. No wire format, record, or
    stored row changes.

## 2026-12-09 — Round history shows its scoring arithmetic

89. **A scored round explains its points below its words.** When at least one player earned
    points in a finished round, the round record ends with a faint arithmetic line for each
    scoring word, for example **apple — 2 matches × 5 characters = 10 each**. The calculation
    sits below the word rows rather than beside the round total, is skipped when the round
    scored nothing, and is derived from the stored matches, characters, and points rather
    than adding anything to the wire or record.
90. **A link is a first-class world-map selection.** Hovering a line highlights it and shows
    the two labels plus its shared points; selecting it opens a connection card instead of a
    being or room card. Hit testing gives beings precedence, then links inside a six-CSS-pixel
    halo widened by the drawn line, then room interiors, so a line stays selectable inside a
    room without taking the room's whole area. The card reads `buildWorldHistory` and the
    ordinary local record list; it adds no wire format, record, or stored row. A being card
    lists up to eight strongest connections (shared points, then last played) as the keyboard
    path, excluding the seed, banned beings, and untrustable beings, and record score rows
    open those being cards, so a dead room's history still reaches a pair without the canvas.

## 2026-12-09 — One word board and a top score box

91. **The reveal window shows one word board.** The per-player reveal grid is the only place
    words appear during the five-second reveal; the grouped-result preview below it is gated
    by `SHOW_REVEAL_GROUPED_RESULT`, which defaults to false. The renderer and preview
    scoring stay in the tree so the grouped view can be restored without rebuilding it. The
    transient result phase still owns the grouped view when a relay delay keeps it on
    screen, and the round history keeps the per-player words and scoring arithmetic.
92. **The local score sits in the room header.** A square score box in
    `.mmmm-room-head-main` reads **your points**, shows the local being's total in large
    type, and names the target as **of 15 to win**. It is present for waiting and live
    games, hidden in a dead room, and re-renders with the ordinary room clock, so a player
    can read their own score without scanning the being list. No wire, record, or stored
    data changes.
93. **The round header layers its phases.** Phase labels end in *phase*: **thinking
    phase**, **reveal phase**, **result phase**, **final phase**, and **waiting phase**.
    The previous phase peeks above the current one at 30% opacity and one-fifth height; the
    next phase sits below at 50% opacity and two-fifths height with a **next:** prefix. Both
    neighbours carry a 5px left margin and are flattened with a vertical scale rather than
    rotated in 3D, so the three lines read as stacked phase slips. The label is
    presentational only and adds no wire, record, or stored data.

## 2026-12-09 — Connection cards list shared words

94. **A connection card lists the words a pair shared.** The card adds a **shared words**
    section beside the games list. It is built from the same deduplicated round reveals as
    the matched-round count: each normalized word appears once per round in which both
    beings revealed it, with the number of such rounds. Words sort by most shared, then
    most recent, then alphabetically; the card shows the first twelve and a faint line for
    the rest. The list is local, bidirectional-isolated, and adds no wire, record, or
    stored data.

## 2026-12-09 — Late joiners replay the game they missed

95. **A late joiner rebuilds the game from buffered traffic, and only confirmed claims
    veto a start.** The seed replays a room's MMMM envelopes once, when the mesh connects.
    A client that joins a room after that replay used to drop its `game-start` and
    `round-start`, then wait on the “game starts automatically” screen while a room-mate's
    fresh roster claim kept naming the game. Game traffic for a known room is now retained
    while the client is outside it, and while it is inside but has not rebuilt the game yet.
    The per-room buffer is bounded to 8 rooms, 256 envelopes per room, 1 MiB total, and 15
    minutes; duplicates are ignored and the oldest traffic is evicted first. When the
    confirmed roster reaches 2+, the client replays only envelopes whose game ID a confirmed
    claim names, in arrival order. Game starts, round starts, and game ends must be authored
    by a confirmed being; seals and reveals keep their ordinary round-roster checks. A live
    claim from outside the confirmed set no longer vetoes a start or gates a round, so a
    stranded peer's stale game ID cannot wedge the mutually confirmed players. The waiting
    room distinguishes “settling” from “a game is already in progress; you join the next
    round.” No wire format, record, or stored row changes.

## 2026-12-09 — A returning phone recenters the world map

96. **A returning mobile map recenters on self.** When a narrow-screen room closes, the
    world map becomes visible again and centers its camera on this client's being before it
    draws. On a coarse-pointer device the same happens when the page regains focus or
    visibility after being away; focus and visibility share one flag, so returning recenters
    once. A fine-pointer device only recenters when the map itself returns from a room. The
    zoom level is unchanged. No wire format, record, or stored data changes.

## 2026-12-09 — A phone shows the room alone

97. **A narrow screen gives an open room the whole viewport.** At 980px and below the room
    replaces the world map instead of splitting the screen with it. The playing layout uses
    one grid row, hides the landing section, and lets the room view fill the main region; the
    map is paused while hidden and resumes with its layout, centered on the player's being,
    when the player leaves, or when the viewport widens past the breakpoint mid-room. Wide
    screens keep the persistent-map drawer. This supersedes decision 57's pinned map dock,
    left rail, and keyboard-shortened dock. No wire format, record, or stored row changes.

## 2026-12-09 — A dead room card shows its latest game

98. **A dead room opens with its latest game transcript.** Selecting a dead record from the
    room list still opens the room card, but the card now shows the newest local game record
    inline: date, outcome, witness count, room limits, every round's reveals, final scores,
    and witness names. Earlier games stay as compact record rows that open the existing
    record card. A dead room with no local game record says so, and a live room keeps its
    compact record list. The card reuses the record renderer and adds no wire format,
    record, or stored row.

## 2026-12-09 — Live starts and ends require a confirmed author

99. **Only a confirmed participant can start, advance, or end a live game.** The live
    `game-start`, `round-start`, and `game-end` handlers now recompute the confirmed roster
    from the current claims instead of trusting a signed author whose room and game IDs
    merely match. The author must be in that roster (or the stored confirmed snapshot when
    the tick has not caught up) and must name itself in the announced roster. A start's
    players must be confirmed peers or, for a round boundary, current game participants
    with unexpired exit grace; the roster cannot exceed the room's capacity. A game end's
    scores and winner must name current game participants. Adopting a game from a buffered
    `round-start` still requires a live claim that names the game, but only a confirmed
    author supplies the boundary. Seals and reveals keep their existing round-roster
    checks. This blocks an outsider who knows the room and game IDs from starting a game,
    advancing a round, injecting a player, or replacing the result. No wire format, record,
    or stored row changes.

## 2026-12-10 — Game Night redesign

100. **The UI follows the Game Night mockups without protocol changes.** The game moves to a
     dark theme with Rubik and Manrope (OFL; Rubik replaced Unbounded, see 115) and Lucide icons (ISC, inlined in
     `src/mmmm/icons.ts`). The welcome is four full-page steps with a fixed bottom button.
     The player map, round history, and past games open as separate pages instead of
     sharing the lobby. Ban moves from the score row into the player card. No wire format,
     record, or stored row changes.
101. **Only one tab plays at a time.** Tabs of one browser profile share the stored mask, and
     the seed keeps one session per being, so two live tabs replaced each other's seed
     connection every few seconds. `src/mmmm/main.ts` holds a Web Lock; a second tab shows
     a notice and can take over through a `BroadcastChannel` message, which stops the other
     tab's app.
102. **Automatic rooms and the create dialog offer room audio by default.** A room's audio
     flag stays immutable, so voice could never be turned on mid-game in an automatic room.
     Automatic rooms now set `audio: true`, and the create dialog's voice switch starts on.
     Audio itself still starts only when each player enables it, as US-15 requires.
103. **Display names come from curated lists, not from the ID words.** A player is shown
     as an adjective plus the animal or fruit on their avatar ("Brave Fox" 🦊), a room as
     an adjective plus the place on its badge ("Cozy Campfire" 🔥). Both derive from a hash
     of the ID, so every device shows the same name. The lists hold 128 × 64 player names
     and 32 × 32 room names; the 8 ID words stay available under "Technical details" in
     the player's own card. A verified nickname still wins over the generated name.
104. **Desktop gets two columns; long game lists page by five.** From 1024 px wide the lobby
     puts Play now and scheduled games beside the open rooms, and a room puts the game stage
     beside a sticky players panel. Phones keep one column. Lists of finished games and
     connections show five rows with a "Show more" button. Every player card, not only your
     own, shows the 8 ID words under "Technical details" so friends can check each other on
     a call. The round result uses the same word board as the reveal.
105. **Record transfers are limited to the game's players.** A client answers a
     `record-offer` only when both the sender and itself are among the offer's players,
     keeps at most eight transfers in flight, and drops a transfer after 60 seconds. It
     serves a `record-request` only to a player of that record, at most once per requester
     and record every 30 seconds (and at most 256 such windows at a time), because every
     served chunk is published to the whole mesh. A chunk outside its declared count is
     ignored.
106. **Invite links lead to the inviting player, not to a room.** "Invite a friend" shares
     `/mmmm/?with=<beingId>` with the text "Come play a quick word game with me! Tap the
     link to join my room:" and the link on its own line. The link travels inside the share
     text because some share targets glued a separate `url` onto the text and produced a
     broken address; without a share sheet the whole invite is copied. Naming the player
     instead of the room keeps the link working after the inviter is moved, or their room
     ends or splits. Opening the link removes the parameter from the address, then looks for
     the inviter's newest live seat claim (the same liveness rule that counts a room's
     players, so a replayed old roster does not count) for up to 10 seconds, counted only
     while no dialog such as the first-visit welcome is open. It joins that room ahead of the
     remembered room and automatic entry. An inviter who is not in a game, or whose room is
     full or ended, gives a notice and normal entry. Your own link and links from banned
     players are plain visits. After inviting from a room, a lone player is not moved to
     another room after 8 seconds; the hold ends when another player is confirmed in the
     room or the inviter leaves. The being ID in the link is already public on the mesh.
     This implements "a room may also be opened by exact identifier" through the player.
107. **The room view is patched in place, and one Send makes one seal.** The room panel
     re-renders on every roster beat, and replacing its markup wholesale wiped a word typed
     into an unfocused field and swallowed a Send tap that landed mid-render. The room now
     patches its existing DOM to the new markup (attributes and text only; input values are
     never touched), so the field, its text, focus, and a pressed button survive. Sealing is
     serialised: a second Send or Enter while the first seal is being hashed is ignored,
     because two seals with different nonces left peers holding one commitment while this
     browser revealed the other, so the word could not score. A Send after the think phase
     ends, or after the round changed during hashing, shows "Time's up for this round".
108. **Bans are presented as "Mute", and the list lives in your own card.** The local ban of
     FR-18 is unchanged, but the game calls it muting, because it only changes what this
     browser shows and plays with: the other player is not told and can still see your
     card. The top-bar "banned N" chip and the separate bans dialog are gone. Your own card
     lists muted players under a folded "Muted players" block beside Technical details,
     newest first, each with Unmute; the fold stays open across an Unmute. Opening a muted player (from a
     list or a link) shows a small card with "Muted since…" and Unmute instead of a notice.
     The mute confirmation states what muting does in four plain lines. Notices now sit
     above dialogs, so a message about the open card is visible.

## 2026-12-13 — A first visit plays with bots

109. **A first visit starts a practice game against two bots instead of the welcome.** Ad
     traffic showed 95% of first visitors leaving the four-step welcome without a tap, and
     the few who reached a room were alone, so no round could start. Practice is local: no
     room is announced, nothing is signed, recorded, or witnessed, and the mesh is
     untouched; automatic entry, rejoin, and invites wait while it runs. It shows only to a
     visitor who has not seen the welcome and did not arrive through an invite link;
     `?practice` forces it. The page is framed as a warm-up ("Warm-up · you + 2 practice bots · then
     real people"); each bot carries a "bot" tag and shows "typing…" until it sends.
     Its goal is real play: a card under every round says real games are with people,
     shows how many players are online when there are others, and offers "Invite a
     friend" (shares the `?with=` link, leaves the warm-up, and holds the next room for
     the friend) and "Join a live room" (automatic entry). They cannot see
     the sealed word. The model chooses their words every round (item 112); the only
     built-in words are an emergency plan for when it never answers: two different
     common words in the browser's language that no bot has written yet. Rounds last up to 20 s and reveal as soon as all three have
     sent; a round the player sits out waits for a tap. A practice game is a full game:
     first to 15 points wins (30 rounds at most), so a match does not end it. The end shows the
     winner, final scores, the three rules, the same invite card, and "Warm up again";
     "Save" stays in the header. Practice games stay out of signed records, round receipts, and the
     world map, which hold games between real beings; this browser keeps only a count of
     its AI games, wins, and best score (`mmmm-practice-stats-v1` in local storage), and
     `practice_finished` reports the result to PostHog. Ending practice counts as having
     seen the welcome, which stays behind the ? button. A lone waiting room offers
     practice too. This does not change the protocol or scoring rules; the spec's
     "no prompt" still holds.
110. **"Save game" keeps the game past the in-app browser.** Facebook and Instagram open ads
     in a browser that forgets the page. On Android inside those apps it hands
     `/mmmm/?ref=save` to Chrome through an `intent:` URL (falling back to the same URL);
     elsewhere it opens the share sheet or copies the link, with a hint to use "Open in
     browser". `?ref=save` skips practice and is removed from the address on load.
111. **Practice reports to PostHog.** Events: `practice_started`, `practice_word_sent`,
     `practice_round`, `practice_first_match`, `practice_finished`, `practice_ended`,
     `save_game`, and `mmmm_saved_link_opened`, each with the practice source (first
     visit, waiting room, or replay) where it applies.
112. **Practice bots can ask a small model for their words.** Every round, the first included,
     the client posts the revealed rounds and the browser language (`{ rounds: [{ you,
     pip, juno }], language }`, at most 30 rounds, each a single word) to the
     practice-words endpoint. On an empty board the model lists common opening words in
     that language, and Pip opens with one of the top three. The seed asks Claude Haiku 5.5 at low
     effort, with a JSON schema for `{ guesses }`, for the human's five most likely next words,
     most likely first, in the human's language. Asked for a single most likely word, the
     model nearly always named the human's own last word, so the bots only echoed the
     player; the prompt now says the human moves on, and the seed also drops that word.
     The bots also fed on their own words (the model guessed the player would
     copy a bot, so the bots wrote that word again every round), so the request lists every
     word the bots have written as off limits and the seed drops those too. Pip takes the
     top of six guesses and Juno a random one of the rest. A 429 skips one round instead of
     turning the model off. The earlier rule-based strategy (echo the player, copy the
     board, mirror from round 6) is gone: the model plays. The model never sees the word the
     player is typing now: like a real player, it reads only the board. The rule-based
     words are planned first. While the model is asked, the bots hold their words (the
     player has 20 s, the requests up to 10 s, each model call up to 7 s); a bot that was due
     sends 0.5–2 s after the answer. The request is retried once within 10 s; only when no answer arrives do the
     bots use the emergency words. The model's words replace the rule
     entirely, with no forced echo of the player's word, so matches come from meaning. The key stays on the seed (`ANTHROPIC_API_KEY`); without
     it the endpoint answers 503 and the client stops asking. Requests are limited per
     client address (20 per 10 minutes) and per UTC day (3000 model calls), both set by
     environment. `practice_round` reports `ai` so match rates can be compared.
113. **The practice-words endpoint can run as a Cloudflare Worker.** The game's host is
     managed elsewhere, so `workers/practice-words` serves the same request and answer from
     a Cloudflare account the game's operator controls, with the key as a Worker secret.
     It answers only origins listed in `ALLOWED_ORIGINS` (403 otherwise, before any model
     call), limits each address with Cloudflare's rate-limit binding (30 a minute), and
     keeps a soft per-instance daily cap; the Console workspace spend limit is the hard
     cap. `PRACTICE_WORDS_URL` in `src/mmmm/practice-endpoint.ts` points the client at it,
     and the seed adds that origin to its `connect-src`. Empty keeps the seed's own route.

114. **Phones in ad in-app browsers get one screen at a time.** Recordings of Facebook
     in-app visitors showed taps that never reached the old four-step welcome and exits
     within seconds. So the "?" button opens one sheet (three short rules, "Try it now"
     into a warm-up, the example clips folded behind "Watch people play"), not a stepper.
     A warm-up result fits one phone screen: the words, one line of advice, and "Next
     round" with its countdown; the points table hides there on phones, a no-match round
     shows no banner, and the way to real people is a quiet strip ("Invite", "Find
     players") until the final screen's full card. Each new round or result opens at the
     top of the page. Pages also turn off text boosting, overscroll and double-tap zoom.

115. **Rubik is the display face.** Rubik (OFL, Latin and Cyrillic, served as three woff2
     subsets by `unicode-range`) replaces Unbounded for headings, timers and buttons, and
     also sets the words players write (input, sealed word, reveal, last round, match
     tiles), since those words are the game. Unbounded was too wide for phone headings
     ("Write one word" wrapped). Manrope stays for small text.
115a. **The online count leaves this player out.** The lobby says "N players online now"
     for other players only, or "No one else online yet" when nobody else is there.

116. **The bots write a new linking word every round.** That is how the game is played:
     after a reveal, each player looks at the last round's words and writes a new word
     that links them (or follows one of them), hoping to land on the same meaning as the
     others; nobody copies an old word. The model gets the board, with each round's
     match marked, and for each bot returns three new candidates and a short why. Pip
     takes the most obvious link of the whole board, Juno a different likely one, often
     the plain association of the human's last word. The server takes each bot's first
     candidate that was never written in the game and is not the other bot's word. The
     why is kept for tuning only: `?why` shows it under the bots' words; by default it
     stays hidden, so it never steers the player. Round results advise "write a new word
     that links these", not copying.

117. **Warm-ups count on your own card, next to real games.** Each finished warm-up is
     kept in this browser (`localStorage`, `mmmm-practice-games-v1`, the last 200): when it
     ended, rounds, your points, the winner, and the rounds and points you shared with each
     bot (a matched round is worth the word's letters, the per-pair score of a real game).
     Your own card adds them to its games and points, lists Pip and Juno under connections
     (marked "bot"), and lists each warm-up under "your games". Nothing of a warm-up enters
     signed records, other players' cards or the world map: those are built from games
     every player signed and are shared over the network, and a bot never signs.
     A warm-up the player leaves early (back button, "Find players", closing or reloading
     the tab) is kept too once they sent at least one word, marked "left early" with no
     winner.
     Each warm-up also keeps its words, round by round, so Pip and Juno behave like any
     connection: their row opens a card with warm-ups together, matched rounds, shared
     points and the shared words; a warm-up row opens its rounds, read-only. Playing again
     ("New warm-up") always starts a fresh game; an old warm-up is never resumed.

118. **The bots are Maple 🍁 and Moose 🦌.** Canadian names with a face people know,
     instead of Pip and Juno. Only the names and emoji changed: the ids stay `bot-pip` and
     `bot-juno` (the model's answer keys `pip` and `juno` too), so warm-ups and connections
     stored before the rename keep counting.

119. **Round 1 draws from a built-in list; later rounds follow the player's language.**
     The model gave the same two openers almost every game, so round 1 no longer asks
     it: each bot draws a different word at random from 60 common first words in the
     browser's language (English or Russian). From round 2 the model writes in the
     language of the player's latest word, whatever the browser says, and the
     emergency words switch lists the same way (Cyrillic → Russian, Latin → English).

120. **A room keeps its game traffic for the whole game, so a leave and join-back rebuilds
     it.** The client used to keep the active room's game traffic only until the game was
     rebuilt. A player who left mid-game and joined back in the same page load gets no new
     seed replay, so the rebuild found only the first `game-start` and showed round 1 "Get
     ready" while the others waited up to the 5-minute timeout for that player's seal. The
     active room's traffic now goes into the same bounded buffer (FR-4) for the whole game;
     a join-back replays every round it holds and, inside the 30-second exit grace, keeps
     its seat for the current round.

121. **Real rooms use the warm-up's round copy and compact result.** The think screen
     says "Any word. Same word as someone? You both score." in round 1 and "A new word
     that links the last round. Where will minds meet?" after it. The reveal and result
     drop the no-match banner, the "Everyone's words" label and each word's "no match ·
     total N"; a word shows "+N" only when it matched, one tip line follows the words,
     and the countdown reads "Next round in Ns". Totals stay in the players list. A real
     room keeps its shared countdown instead of a "Next round" button, because every
     player starts the next round together.
