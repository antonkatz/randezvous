# internet + MMMM

Two products share one permissionless, peer-to-peer base.

| Product | URL | Source | Spec |
| --- | --- | --- | --- |
| **internet** | `/internet/` | `src/internet/` | [`docs/internet/SPEC.md`](docs/internet/SPEC.md) |
| **MMMM** | `/mmmm/` | `src/mmmm/` | [`docs/mmmm/SPEC.md`](docs/mmmm/SPEC.md) |

The site root lands on MMMM: `/` redirects to `/mmmm/`. The base keeps its direct entry
at `/internet/`, and both products remain on the same origin.

**internet** is the full RDZ base: a peer-to-peer board for rendezvous, presence,
photographs, and live voice. **MMMM** (Massively Multiplayer Mind Meld) is the game built
on that base. It is playable now; the canonical rules and wire format are in the game spec.

Everything is permissionless. There are no accounts, no stored media, and no central
application server. The seed is optional headless WebRTC infrastructure.

## Run locally

```bash
npm install
npm run dev
```

- MMMM landing page: `http://localhost:5173/mmmm/` (the root `/` redirects here)
- internet base: `http://localhost:5173/internet/`

Vite proxies `/signal` to the local seed peer on `:8787`.

Production-style preview:

```bash
npm run build
npm start
# open http://localhost:8787/
```

## Scripts

```bash
npm run dev          # Vite + seed peer
npm run dev:web      # UI only
npm run dev:seed     # seed peer only
npm run build        # typecheck, app build, server build
npm start            # serve dist/ + headless WebRTC seed on :8787
npm test             # unit tests
npm run test:e2e     # build + Playwright end-to-end tests
npm run test:e2e:group  # build + multi-browser group tests
```

For E2E, install Chromium once:

```bash
npx playwright install chromium
# or:
PLAYWRIGHT_CHROMIUM_PATH=/usr/bin/chromium npm run test:e2e
```

The group suite in `tests/e2e/group/` drives several isolated browser contexts at
once. It builds and serves the app locally by default. To run the same suite
against a deployed instance, point `E2E_BASE_URL` at the deployment root:

```bash
E2E_BASE_URL=https://example.com npm run test:e2e:group
```

The deployed app must be served at `<base>/mmmm/`. When `E2E_BASE_URL` is set,
no local build or seed server is started.

## Repository layout

```text
internet/index.html      internet product entry
mmmm/index.html          MMMM product entry
index.html               root redirect entry for /mmmm/
src/internet/            base protocol, app, and UI
src/mmmm/                game entry and UI
server/index.ts          static server + headless seed peer
docs/internet/           base spec, brief, decisions, future spec
docs/mmmm/               game spec and decisions
archive/                 old implementation, not built or tested
```

The game may import base modules. The base never imports game modules and remains complete
without `src/mmmm/`. Both products share the same origin, IndexedDB database, and active
mask.

## internet base

The base is a permissionless, peer-to-peer rendezvous board.

- No accounts.
- No stored media.
- Presence is announced with signed `PING` messages. A peer may declare itself
  `untrustable`; it remains visible and relayable but is never verified or pinned.
- A rendezvous is just beings announcing `GOING` to a channel at a time.
- Each online being shows `direct` or `relay`. Relayed `PING`, `GOING`, and `MMMM` envelopes carry signed hop receipts, so the row can list observed relay peers; the seed is an ordinary hop. Paths are session-only observations of messages received from that being, never routing.
- Images and live voice travel directly between browsers over WebRTC.
- Any being can be banned locally. A ban is browser-wide, silent, one-way, not a report, and
  drops that being's traffic and media without relaying it.
- Local audio cues distinguish incoming media requests, voice start, and voice end.
- The seed is a headless WebRTC peer with an ephemeral being identity. It appears as
  `seed: <domain>`, declares itself untrustable, is never verified or pinned, can replay
  `PING`/`GOING` and relay `SIGNAL`/`MMMM` over WebRTC, and never joins a game or receives
  images or audio.

The canonical specification is [`docs/internet/SPEC.md`](docs/internet/SPEC.md). Deferred
features are in [`docs/internet/FUTURE_SPEC.md`](docs/internet/FUTURE_SPEC.md). The old spec
is reference only in [`docs/internet/SPEC_v0.md`](docs/internet/SPEC_v0.md). The complete
wire-format reference, with payload examples for every message type, is in
[`docs/MESSAGES.md`](docs/MESSAGES.md). Archived legacy code lives in
[`archive/`](archive/README.md).

### How the base works

```text
Browser A ◄════ WebRTC data channel: PING / GOING / SIGNAL ════► Browser B
     ▲                                                                ▲
     └──────────── WebRTC mesh ── headless seed peer ─────────────────┘
```

The seed only carries the bootstrap SDP/ICE exchange over WebSocket. The first WebRTC data
channel is then used for application messages and for peer-assisted signalling; connected
peers relay `SIGNAL` for other peers.

1. Each mask creates a persistent P-256 keypair in IndexedDB.
2. A browser can hold several masks, but exactly one is active.
3. The being ID is the first 88 bits of `SHA-256(public key)`. It renders as 8 words and 11
   emoji.
4. Every message is canonicalised, signed, and carries the author's public key.
5. `PING` announces presence every 3 minutes; a being stays online for 5 minutes after the
   last valid `PING`.
6. `GOING` announces a rendezvous channel and a time.
7. Images and voice can be requested directly from a verified being or inside a channel,
   and only between beings who have verified each other.
8. An image offer shows the sender and a numeric size in MB only. The recipient must accept
   before any bytes move. Accepted images open heavily blurred until the recipient chooses
   **remove blur**.
9. Audio is pairwise, has no time limit by default, and never records or uploads.

### Verification

Each being has eight words derived from their public key. Compare those words out loud or
through another app, then mark the being verified. There is no pairwise code. Verification
is local and persists in IndexedDB.

A verified being can also be given a local nickname. The nickname is per mask, never sent
to anyone, and never replaces the eight-word and eleven-emoji verification identity.

Only verified beings can open a media or channel connection. Unverified beings remain
visible for discovery and verification. Media requests only appear when both beings have
verified each other.

### Signalling privacy

The **verified only** switch beneath the landing network traffic feed limits direct WebRTC
mesh links and `SIGNAL` traffic to beings verified by the active mask. It is also available
in the mask switcher. Enabling it closes existing unverified direct links; verifying a being
makes that being eligible immediately. Turning it off restores the permissionless mesh.

The preference is off by default and persists separately for each mask. The headless seed
remains available for bootstrap, and public `PING`/`GOING` discovery stays open.

## MMMM

MMMM is a real-time one-word matching game built on the same mesh and identity as the
internet base.

- A **room** is a public, channel-like entity with an immutable capacity, points target, and
  word list. Defaults are 5 players and 15 points, and new rooms use an odd capacity from
  5–15. A room may also offer an optional live audio channel; audio is always off by default
  and each player opts in after joining.
- Arriving clients join the open room with the fewest players automatically, or create and
  join a five-player room when none is open. A client that stays alone in a waiting room for
  8 seconds moves to a room with other players; if every other room is lone, the lowest room
  ID stays and the higher room IDs move to it.
- A page reload rejoins the room the active mask was in before the reload, including a full
  room that still lists it, and rebuilds the live game from the signed traffic still
  available. A seal made before the reload can still be revealed in the same round.
- A game starts automatically with 2+ confirmed players. Players can join until the room is
  full; late joiners enter the next round.
- A full room splits after a normal target game into two child rooms when its confirmed roster
  is full and its odd capacity is 5–13. 5 players become 2+3, and 7 become 3+4. Each child
  gains two capacity slots and doubles the parent's points target (15 → 30 → 60 → …),
  keeping the parent's audio flag and word list. A 15-player room cannot split within
  the 16-seat ceiling and rematches instead. The parent becomes a dead, read-only record.
- Every round, each player seals one word from the room's word list. Only the hash is
  exchanged at first.
- The think clock starts at 20 seconds. Each submission adds 10 seconds up to 60 seconds,
  and a round ends immediately when every player has submitted.
- Words reveal together and every peer verifies every hash.
- Each other player who chose the same word is one point, multiplied by the number of
  characters in the word. First to the points target wins.
- Rooms keep game records. Peers lazily co-sign records through a witness chain.
- A room dies when no beings remain, or after a game when fewer than 2 players remain. Dead
  rooms keep their records but leave the World Map; their concluded games stay visible through
  recorded beings and links.
- The `/mmmm/` landing is a World Map of beings connected by shared recorded match points.
  Rooms are large circles that hold their confirmed players.
- The seed publishes flash-mob events from `events.json`; registration is local and
  participation is simply being online during the event window.
- Dead rooms keep their records in the room list but can never be joined and never return to
  the World Map.

### Rosters, splits, and divergence

A room's **confirmed roster** is the largest set of connected players whose latest signed
roster claims list every other member. Ties go to the set containing the lowest canonical
being ID, then the lowest roster hash. Roster changes apply at round boundaries: joiners
start the next round at 0, leavers are removed after the current round, and a leaver in the
current round counts as no-answer.

If peers cannot converge on one roster, each mutually agreeing subgroup of 2+ may play a
separate game with its own game ID. These split games are valid records and never merge
retroactively.

A full room splits into two child rooms only after a normal target game, when the roster is
full, capacity is odd and between 5 and 13, and both children stay within the 16-seat
ceiling. The roster is sorted by canonical being ID; the lower half joins one child and the
upper half the other (5→2+3, 7→3+4). Child IDs are deterministic from the parent ID and child
index. Children inherit the audio flag and word list, gain two seats, and double the points
target (15 → 30 → 60 → …). A
15-player room does not split and rematches.

Banning a player removes them from your live roster and current round without ejecting you.
Play continues if 2+ confirmed players remain; otherwise the normal abandonment/death rules
apply. The room may still diverge or split rather than include the banned being.

A room dies when it has no confirmed players, or after a game when fewer than 2 remain. A
round that cannot reach two valid seals for five minutes ends the game as abandoned; clients
return to the world map and the room becomes dead.

The full game spec is [`docs/mmmm/SPEC.md`](docs/mmmm/SPEC.md). The implementation is
playable against that spec.

### Seed events

The seed loads `events.json` at startup, or the file named by `MMMM_EVENTS_FILE`:

```json
{
  "events": [
    {
      "id": "midsummer",
      "title": "Midsummer mind meld",
      "description": "Be online for one word.",
      "startsAt": 1798761600000,
      "endsAt": 1798765200000
    }
  ]
}
```

Events are display-only seed control data. Registration is local; participation is just
being online during the window.

## Network traffic and public addresses

The internet base exposes a local network traffic view for debugging the WebRTC mesh. It is
a session-only, 250-event log of routing metadata with direction filters. It never displays
signatures, public keys, SDP/ICE bodies, media bytes, or IP addresses.

The traffic feed header shows this browser's all-time total of distinct relayed messages.
The traffic page breaks that total down by day and shows the connected seed peer's
in-memory counters. MMMM game envelopes count toward these totals when forwarded but are
never listed in the base traffic log. The aggregate counters are local, count-only
observability and are never uploaded or shared.

Selecting the **live** status opens a connection panel. **Check addresses** asks
icanhazip.com's family-specific echo services for the public IPv4 and IPv6 address this
network presents. The check runs only when pressed, reports a family the network cannot
reach as **not available**, and never stores or shares the result.

## Deployment

```bash
npm ci
npm run build
HOST=:: PORT=8787 npm start
```

Put the server behind TLS. The public origin must be HTTPS because Web Crypto and WebRTC
require a secure context. The server serves `dist/` and WebSocket upgrades at `/signal`.
The built entries are `dist/index.html` (a redirect to `/mmmm/`),
`dist/internet/index.html`, and `dist/mmmm/index.html`.

Environment:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8787` | HTTP + WebSocket port |
| `HOST` / `RENDEZVOUS_HOST` | `::` | Listen address |
| `RENDEZVOUS_MAX_SESSIONS` | `512` | Global live WebSocket sessions |
| `RENDEZVOUS_MAX_PER_IPV4` | `32` | Live sessions per IPv4 address |
| `RENDEZVOUS_MAX_PER_IPV6_PREFIX` | `32` | Live sessions per IPv6 `/64` |
| `RENDEZVOUS_TRUST_PROXY` | unset | Set to `1` only behind a reverse proxy that supplies `X-Forwarded-For` |
| `VITE_SEED_URL` | same-origin `/signal` | Build-time seed override |
| `MMMM_EVENTS_FILE` | `events.json` | Seed flash-mob event configuration file |
| `ANTHROPIC_API_KEY` | unset | Lets MMMM practice bots pick words with Claude Haiku 5.5; without it they use a built-in rule |
| `PRACTICE_AI_PER_CLIENT` | `20` | Practice word requests per client address per 10 minutes |
| `PRACTICE_AI_PER_DAY` | `3000` | Practice word model calls per UTC day for the whole seed (cost ceiling) |

IPv6 is limited by `/64`, not `/128`, because one host can bind many privacy addresses. If
the seed sits behind a reverse proxy, set `RENDEZVOUS_TRUST_PROXY=1` only when exactly one proxy
sits in front of it and that proxy replaces or appends to `X-Forwarded-For`. The seed uses
the rightmost entry, the one the proxy wrote, so a client cannot choose its own admission
key. Without the setting every user counts as the proxy's address and the per-IPv4 limit
will be reached by the thirty-third live session.

## Testing on a phone

Phones require a secure context for Web Crypto and WebRTC. Open the same HTTPS URL on both
devices. A plain `http://192.168.x.x:5173` page cannot use Web Crypto or WebRTC; the base
shows an **HTTPS required** screen instead of failing silently.

For local phone testing, expose the Vite port through an HTTPS tunnel and open the tunnel
URL on both the phone and the desktop. Both devices then use the same same-origin seed.
Alternatively use the production TLS deployment.

## Limitations

- No TURN is configured; some NAT pairs will not connect.
- No universal reachability is promised.
- Seedless first contact requires an existing signalling path. A cached peer registry helps
  reconnect, but a browser cannot receive inbound sockets on its own.
- The base stores masks, verification, the peer registry, pins, and recent signed messages
  locally. Images are not kept after dismissal. MMMM live room state is session-only;
  game records and dead rooms persist locally.
- Clearing site data removes every mask. There is no recovery or multi-device sync.
- Messages dated more than one minute in the future are rejected. Ordinary phone/desktop
  clock skew up to one minute is tolerated; larger skew makes the affected request time out
  with a visible notice instead of hanging.
- Personal being bans are implemented and local to the browser profile. Auto-banning peers
  that send invalid `PING` timestamps is a separate deferred feature.
- MMMM rooms are live, but there is no global leaderboard or authoritative record store.
  Records are local transcripts with witness signatures. The World Map is local to the
  records and presence a peer has seen.

## Third-party notices

- BIP-39 English word list (MIT) — 2048-word identifier and verification vocabulary.
- werift (MIT) — headless WebRTC peer used by the seed server.
- Instrument Serif and DM Sans (SIL Open Font License) — see `public/fonts/`.
