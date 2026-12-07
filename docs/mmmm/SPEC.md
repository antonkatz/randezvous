# MMMM — Massively Multiplayer Mind Meld

**Status:** canonical game specification. The base product is specified in
[`docs/internet/SPEC.md`](../internet/SPEC.md); this file specifies the game built on it.
The implementation at `/mmmm/` covers rooms, the force-graph landing, automatic games,
sealed rounds, scoring, records, witness signatures, seed events, and dead rooms.

---

# Objective

MMMM is a permissionless, real-time word-matching game for rooms of beings.

> No prompt. One word. Everyone at once.

Players in a room seal one word each. When the round ends, the words reveal together and
every peer verifies every hash. A player scores once for every other player who chose the
same word, multiplied by the number of characters in that word. Games end when a player
reaches the room's points target. Rooms keep records of the games played in them, and dead
rooms become the archive of the network.

The game is good-faith. It guarantees that honest clients share a rule set and can verify
one another's signed submissions. It does not claim Byzantine consensus, a global
leaderboard, or protection against a modified client.

## Relationship to the internet base

- The base product is served at `/internet/` and its source lives in `src/internet/`.
- The game is served at `/mmmm/` and its source lives in `src/mmmm/`.
- The site root lands on the game: `/` redirects to `/mmmm/`, which stays the game's
  canonical URL.
- Both products share one origin, one browser profile, one IndexedDB, and one active mask.
- MMMM reuses the base's P-256 being identity, 88-bit word and emoji identifiers, signed
  envelopes, WebRTC mesh, peer-assisted signalling, flood-once relay, deduplication,
  clock-skew tolerance, seed bootstrap, verified-being display, and local nicknames.
- Local being bans are browser-level and apply to the game. A banned being is never a room
  peer, roster member, audio peer, witness, or score participant for this client.
- MMMM adds the `MMMM` game envelope family defined by this spec. The base relay carries it
  as opaque signed game traffic. The base board, channel screens, request surfaces, and
  traffic view never display it, but relay counters count forwarded `MMMM` envelopes like
  any other valid signed application envelope.
- The seed is a regular relay peer with an ephemeral being identity. It declares itself
  untrustable, is never verified or pinned, and never joins a game.
- MMMM does not use photographs or stored media. A room may opt into a live audio channel,
  but audio is always off by default and never starts automatically.
- The base must not depend on MMMM. Removing `src/mmmm/` and the `/mmmm/` entry leaves the
  base complete.
- MMMM source may import base modules. Base source must not import game modules.

## Non-goals

- No account, registration, invite, or approval.
- No central game server, authoritative clock, or database.
- No private-room guarantee. Rooms are public.
- No stored media, chat, teams, tournaments, or global leaderboard.
- No always-on or recorded audio. Room audio is opt-in, live-only, and never transcribed,
  stored, or sent to a relay as media bytes.
- No moderation authority at play time. The dictionary is a fixed shared vocabulary, not a
  reporting, blocking, or runtime moderation service, and it does not promise content
  safety. Words are UGC and are rendered as escaped text.

---

# Glossary

| Term | Meaning |
| --- | --- |
| **Room** | A public, channel-like entity with an 88-bit ID, immutable configuration, and a state: waiting, active, or dead. |
| **Open room** | A room that is not dead and not full. |
| **Full room** | A room whose confirmed roster has reached `maxPlayers`. |
| **Game** | One run in a room, from a confirmed roster of 2+ to the points target or room death. |
| **Round** | One seal, reveal, and score cycle. |
| **Dictionary** | The content-addressed, immutable list of words a room accepts. |
| **Seal** | A private commitment to one normalized word. |
| **Reveal** | The word and nonce that open a seal. |
| **Match** | Another player who revealed the same normalized word. |
| **Confirmed roster** | The mutually agreeing set of players a peer can verify in a room. |
| **Starter** | The confirmed player with the lowest canonical being ID. It coordinates game and round starts; it has no scoring or record authority. |
| **Dead room** | A room that has had a game and at some later point had fewer than 2 players left. A dead room is read-only and final. |
| **Record** | A peer's local transcript of a game, assembled from signed envelopes. |
| **Witness signature** | A peer's signature approving a record after verification. |
| **Event** | A seed-authored flash mob with a time window. |
| **Audio room** | A room whose immutable configuration offers an optional live audio channel. |
| **Audio channel** | A session-only, opt-in live voice mesh among confirmed players in an audio room. It is always off until each player enables it. |
| **Banned being** | A being banned on this browser under the base's local ban policy. |

---

# User Stories

## US-1 — I land on the room graph

As anyone arriving at MMMM, I want to see the rooms that exist as a living graph, so that I
can understand the network at a glance and join a room.

**Acceptance criteria**

- The MMMM landing page is a canvas force graph. Each circle is a room.
- Active, waiting, full, and dead rooms are visually distinct without relying on colour
  alone.
- Two rooms are linked when they share recorded participants. More shared participants
  means more attraction and a stronger visible line.
- The graph never allows two room circles to come closer than a 5 CSS-pixel gap.
- Selecting a room opens its panel: identifier, game state, configuration, current players,
  and either a join action or its dead-room record.
- A semantic room list exposes the same rooms and actions to assistive technology.
- The `/internet/` landing page keeps its existing board and is not replaced by this graph.

## US-2 — I am offered a room when none are open

As anyone arriving with no open room available, I want a create-room dialog, so that I am
not left on an empty graph with no next step.

**Acceptance criteria**

- After initial discovery, if this peer knows no open room, the create-room dialog opens
  automatically.
- The dialog is dismissible. It opens automatically at most once per landing load.
- A persistent **create a room** action remains available after dismissal.
- A room is open when it is not dead and not full.
- Full rooms, dead rooms, and rooms with no valid announcement do not suppress the dialog.
- The dialog lets the creator choose `maxPlayers`, `pointsTarget`, and whether the room
  offers a live audio channel before creating.
- Creating a room publishes its signed announcement and opens the room as its first player.

## US-3 — I create a room

As anyone, I want to create a room with a capacity and a points target, so that a game can
form around my rules.

**Acceptance criteria**

- Creating a room generates a fresh 88-bit room ID and a signed room announcement.
- Defaults are 4 players and 25 points, with room audio disabled.
- The creator chooses `maxPlayers` and `pointsTarget` within the allowed bounds.
- The creator chooses whether the room offers an audio channel. The choice is immutable
  like the rest of the configuration; changing it requires a new room.
- Every room pins the creator's current dictionary in its immutable configuration. The
  creator does not edit the list or choose individual entries; a different dictionary
  requires a new room.
- Configuration is immutable. Changing capacity, target, audio availability, or dictionary
  requires a new room.
- The creator is not a host after creation. It has no special join, start, end, or record
  authority, including over audio.
- The room appears in the graph as waiting until 2+ players are confirmed.
- No account, image, voice note, or profile is involved.

## US-4 — I join a room

As a player, I want to join an open room and leave my current room cleanly, so that I can
play without juggling membership.

**Acceptance criteria**

- Joining an open room connects me to its players and adds me to its roster for the next
  round.
- I am an active player in at most one room at a time. Joining another room leaves my
  current one.
- Leaving a room with an active game keeps my recorded participation in that room.
- A peer may advertise that it is in a full room. Honest peers do not confirm it, do not
  count it toward capacity, and do not add it to the game roster.
- Joining a full or dead room is refused with a visible explanation.
- Joining an audio room never enables audio. Neither playback nor microphone capture starts
  until the player explicitly enables the room audio channel.
- Joining a room does not create a base rendezvous, channel, `PING`, or `GOING`.

## US-5 — A game starts automatically

As a player, I want a game to start when the room has enough players, so that I do not need
a host to press start.

**Acceptance criteria**

- A game starts automatically when the confirmed roster has at least 2 players and has been
  stable for the roster settle window.
- No game starts with fewer than 2 confirmed players.
- All confirmed players start at 0 points.
- If the room has multiple games over time, each game starts at 0 points.
- The starter publishes the game start. If the starter is absent or slow, the next-lowest
  being ID may publish it.
- The creator has no special role in starting the game.

## US-6 — A round ends when everyone submits or time runs out

As a player, I want a round to move quickly when everyone is ready and to bound waiting
when someone is not, so that the game keeps its rhythm.

**Acceptance criteria**

- A round starts with a 20-second clock.
- Each distinct player's valid seal adds 10 seconds to the clock, up to a 60-second maximum
  from the round start.
- If every player in the round roster has sealed, the think phase ends immediately, even
  before 20 seconds.
- If the clock reaches its deadline first, the think phase ends with any missing answers
  counted as no-answer.
- Words reveal together when the think phase ends.
- A short reveal grace lets every reveal arrive and be verified; a player who sealed but
  did not reveal scores 0 for the round.
- The result is shown for a short pause before the next round starts.

## US-7 — I submit secretly

As a player, I want only hashes exchanged until the reveal, so that nobody can copy or
pressure me before the round ends.

**Acceptance criteria**

- On submission, I send a commitment to my normalized word and a random nonce.
- Before a seal is published, the client checks the word against the room's dictionary and
  refuses an unknown word with a visible explanation.
- The word itself is not sent until the reveal phase.
- One valid seal per player per round is accepted.
- At reveal, I send the word and nonce. Every peer verifies that the hash matches and that
  the word is in the same dictionary.
- A reveal without a matching seal, a wrong nonce, a wrong room, a wrong game, a wrong
  round, or a word outside the dictionary is ignored.
- A seal or reveal that arrives too late is dropped and, when local, explained.
- Words render as escaped plain text, never markup.

## US-8 — I score when minds meet

As a player, I want matching words to reward everyone who matched, with longer words worth
more, so that the game rewards both agreement and expressive words.

**Acceptance criteria**

- Words are normalized before comparison.
- Only words in the room's dictionary can match or score.
- A player in a group of `n` players earns `(n - 1) × characters` points for the round.
- A 3-way match on a 5-character word gives each player 10 points.
- A solo word scores 0.
- Character count includes every character in the normalized word, including apostrophes
  and hyphens, up to 32 characters.
- Round scores accumulate for the game.
- Scores never go negative.

## US-9 — The first player to the target ends the game

As a player, I want the game to end as soon as someone reaches the room's target, so that
the finish is decisive.

**Acceptance criteria**

- After a round's scores are applied, if at least one player has reached the target, the
  game ends immediately. No further rounds are played.
- The winner is the player with the highest total. If two or more players tie for the
  highest total, the game is a draw.
- The final record shows every player's total and the winner or draw.
- The final scoreboard is shown for a short pause.
- If 2+ confirmed players remain, a new game starts automatically with scores reset.
- If fewer than 2 remain, the room becomes dead.

## US-10 — A dead room keeps its record

As anyone, I want dead rooms to remain visible with their game history, so that the network
has a memory.

**Acceptance criteria**

- A room becomes dead when it has had at least one game and its confirmed roster later
  drops below 2.
- Dead is final. A dead room cannot be joined, revived, or reused for a new game.
- A dead room keeps every game record this peer holds for it.
- A dead room appears on the force graph from local records, not from a live announcement.
- Selecting it opens its records instead of a join action.
- A room that has never had a game is waiting, not dead, even with 0 or 1 players.
- Dead-room records persist in local storage until site data is cleared or the user removes
  them.

## US-11 — Records gain witness signatures lazily

As a peer holding a game record, I want other peers to verify and sign it without anyone
spamming every participant, so that records become more trustworthy over time.

**Acceptance criteria**

- Every peer can keep its own record of a game.
- A record contains the room configuration, roster changes, every round's seals, reveals,
  words, timing, scores, and final result.
- A peer that considers a record complete may offer it to one connected peer that has not
  signed it yet.
- The recipient verifies every signed envelope, every commitment, the roster, and the
  scores. If it approves, it adds its witness signature and stores the record.
- After signing, that peer passes the same offer to one other eligible peer that has not
  signed it. The request moves as a chain, never as an eager broadcast.
- A peer that cannot verify the record does not sign it and does not forward it.
- A record never becomes globally authoritative. It is a locally held transcript with a
  growing set of witness signatures.
- The seed has an ephemeral being identity but never joins a game. It may relay record traffic over WebRTC; it never signs a record as a witness.
- The force graph uses records, including an in-progress game's recorded participants, to
  link rooms.

## US-12 — The seed publishes events

As anyone, I want to see the seed's upcoming flash mobs, so that I can be online when the
network gathers.

**Acceptance criteria**

- Events are authored only by the connected seed. No peer may create an event.
- An event has an identifier, title, description, start time, and end time.
- The seed loads its event list from a configuration file at startup.
- The MMMM landing page shows upcoming and live events in a side panel with live
  countdowns.
- I can register interest in an event. Registration is local and is never sent to another
  peer or to the seed.
- Participating is simply being online during the event window. There is no check-in,
  attendance list, or central participation record.
- If no seed is connected, the event panel says the seed event list is unavailable instead
  of showing stale events.
- The event list is display-only control data. It is never a `PING`, `GOING`, `SIGNAL`, or
  `MMMM` game envelope.

## US-13 — I understand failures

As a player, I want plain-language notices when a room, round, seal, record, or event action
fails, so that I am never left guessing.

**Acceptance criteria**

- A full room, a dead room, an unreachable room, a rejected seal, a missed reveal, a
  record verification failure, an unavailable seed event list, and a clock-skew warning are
  all visible.
- A dead link is not applicable: every round produces a result, even when nobody matches.
- A round result is never silently removed.
- Notices are announced to assistive technology, do not block play, and remain readable for
  at least four seconds.
- Malformed, duplicate, expired, or unauthorized traffic is dropped silently. It is not a
  user action and must not produce error spam.
- A failed action leaves the player able to retry in the next round or room.

## US-14 — I can play on a phone and with assistive technology

As anyone, I want the room graph and game to work on a phone and with a keyboard or screen
reader, so that the game is not limited to a desktop pointer.

**Acceptance criteria**

- The force graph fits a narrow viewport without horizontal page scrolling.
- A semantic room list exposes every node, its state, and its join or record action.
- A selected room panel, the create-room dialog, and the event side panel are keyboard
  operable and focus-managed.
- Phase changes and results are announced with a polite live region. Countdowns do not
  announce every second.
- Meaning never depends on colour alone.
- Reduced-motion preferences stop graph motion and non-essential animation.
- The word field has a visible label and preserves input composition.

## US-15 — I opt into room audio

As a player in an audio room, I want to choose whether to hear and speak with the room, so
that audio is never forced on me.

**Acceptance criteria**

- An audio room starts completely silent on every join and reload. No remote audio plays
  and no microphone is captured before I act.
- The room shows an **enable audio** action. Enabling it requests microphone permission,
  connects me to the other enabled players, plays their audio, and shares my microphone.
- I can mute my microphone while staying connected and hearing everyone else. Mute is an
  action, not a room setting, and is unavailable while audio is off.
- I can turn audio off at any time. Turning it off or leaving the room stops my microphone
  and tears down every audio connection.
- If microphone permission is denied or the microphone is unavailable, audio stays off and
  I see a plain-language notice.
- The room shows whether my audio is on or muted and how many other players are connected.
- Only confirmed players in the room may participate in its audio channel.
- Audio is live only. Nothing is recorded, transcribed, or stored, and no audio bytes pass
  through the seed.

---

# Functional Requirements

## FR-1 — Products, routes, and identity

- The base is served at `/internet/` from `src/internet/`. The game is served at `/mmmm/`
  from `src/mmmm/`.
- Both use the same origin, active mask, IndexedDB, and P-256 identity. There is no game
  account.
- Exactly one mask is active. Only the active mask joins a room, seals, reveals, joins room
  audio, or appears in a roster.
- Switching masks leaves the active room and rejoins as the new mask. Room audio stops.
- A being is an active player in at most one room at a time.
- The game does not create a base rendezvous, channel, `PING`, or `GOING` announcement.
- The base ignores `MMMM` envelopes and keeps its own surfaces unchanged.

## FR-2 — Room entity and announcement

- A room ID is 88 random bits rendered as 8 words and 11 emoji, using the base identifier
  encoding.
- A room announcement is a signed `MMMM` envelope with payload kind `room`.
- The payload carries `roomId`, `maxPlayers`, `pointsTarget`, `audio`, and `dictionary`.
- `maxPlayers` is an integer from 2 to 16 inclusive. The default is 4. It counts the
  creator and every other player.
- `pointsTarget` is an integer from 1 to 1,000 inclusive. The default is 25.
- `audio` is a boolean that says whether the room offers an optional live audio channel.
  The default is `false`. It never means audio is on: an audio room still starts silent for
  every player.
- `dictionary` is the ID of the immutable word list the room accepts. A creating client
  pins its current dictionary; there is no separate creator choice.
- Configuration is immutable. A different capacity, target, audio availability, or
  dictionary requires a new room ID.
- A client that does not have and cannot verify the pinned dictionary does not join the
  room, seal, reveal, or verify its records. It may still show the room as unsupported.
- A room announcement is valid for fifteen minutes from its signed `createdAt`.
- Any player in the room may re-announce the exact same configuration with a fresh
  timestamp to keep the room discoverable.
- A conflicting announcement for the same room ID is ignored and may be reported as a
  collision.
- Rooms are discovered from valid announcements carried by the mesh or replayed by the
  seed. A room may also be opened by exact identifier.
- Room announcements are held in memory and are never written to IndexedDB.
- A room with no game yet is **waiting**.
- A room whose confirmed roster has reached `maxPlayers` is **full**.
- A room that has had a game and later has fewer than 2 confirmed players is **dead**.
- Dead is final. A dead room is represented by records, not by a live announcement.

## FR-3 — Room capacity and honest fullness

- A peer accepts at most `maxPlayers - 1` room peers.
- Once a peer is connected to that many room peers, it refuses additional room
  connections. It does not add the requester to its roster.
- A peer may advertise membership in a full room. Honest peers do not confirm the
  advertisement, do not count it toward capacity, and do not include it in the game roster.
- A full room is not open. A dead room is not open. Every other announced room is open.
- Capacity is enforced only by each peer's behaviour. The protocol cannot stop a
  misbehaving peer from advertising a false membership.
- A room's capacity is fixed for its lifetime.

## FR-4 — Roster gossip and confirmed rosters

- Each player publishes a signed `roster` claim while it is in a room.
- A roster claim carries the room ID, current game ID or `null`, current round or `null`,
  the being IDs the author considers active, and the observation time.
- The author includes itself. A claim is bounded to `maxPlayers` entries.
- Roster claims are exchanged periodically, at most once every 2 seconds per player, and
  are applied at round boundaries. They do not change a round already in progress.
- A player is **confirmed** when every member of the candidate set lists every other member
  in its latest claim and is connected to the room. Connected means an open direct data
  channel or fresh, continuous signed roster claims arriving through any connected peer
  relay. The seed is not required; any MMMM peer can relay. The confirmed roster is the
  largest such mutually agreeing set.
- If several sets have the same size, the set containing the lowest canonical being ID
  wins, then the set with the lowest canonical roster hash.
- A peer only starts or continues a game with a confirmed roster it can verify. A peer
  outside the confirmed set waits and may retry.
- If a room cannot converge, each mutually agreeing subgroup of 2+ may play a separate
  game with its own game ID. Split games are valid records. They do not merge
  retroactively.
- A roster claim from a peer outside the confirmed set never expands the set by itself.
- A banned being is never confirmed, included in a round roster, or counted toward
  capacity, even when another peer's claim lists it.
- If excluding a banned being leaves fewer than 2 local confirmed players, the existing
  split and abandonment rules apply.
- Room audio follows the confirmed roster. A player outside the confirmed set is ignored by
  audio signalling and is not an audio peer.
- A confirmed roster change is applied at the next round boundary:
  - a joiner enters the next round at 0 points;
  - a leaver is removed after the current round;
  - a leaver in the current round is treated as no-answer.
- If the confirmed roster drops below 2 during a game, the game ends as abandoned and the
  room becomes dead.
- No passive membership exists. A being is listed in a room only while it is an active
  player there. Historical room memberships live in records.

## FR-5 — Game lifecycle

- A game starts automatically when the confirmed roster has at least 2 players and has been
  stable for 2 seconds.
- The starter is the confirmed player with the lowest canonical being ID. The role follows
  the current confirmed roster and is re-evaluated at each game and round boundary; it is
  not frozen by the game start.
- The starter publishes `game-start` with a fresh random 88-bit game ID and the starting
  roster. The starter publishes as soon as the game is due. If it does not, the next-lowest
  confirmed player may publish after 2 more seconds, the third-lowest after 4 more seconds,
  and every later confirmed player after 6 more seconds.
- Each peer accepts the first valid `game-start` it sees. A peer that has already accepted
  a game ignores a later start. The deterministic starter role and its escalating fallback
  are what keep honest peers converging.
- A game starts with every player at 0 points and round 1.
- The starter publishes each `round-start` when the round is due. The current lowest
  confirmed player publishes immediately. If the starter is present but slow, the
  next-lowest confirmed player publishes after a 2-second fallback delay and every later
  confirmed player after 4 seconds. If the starter is absent from the confirmed roster, the
  new lowest confirmed player takes the role and publishes immediately.
- Each peer accepts the first valid `round-start` it sees for a round. A later duplicate
  for the same round is ignored.
- A game ends immediately after a round's scores are applied when at least one player has
  reached `pointsTarget`.
- The winner is the player with the highest total. An exact tie for the highest total is a
  draw. There is no extra round.
- If the confirmed roster drops below 2 during a game, the game ends as abandoned. No
  winner is declared for that game.
- After a normal game end, the final board is shown for 10 seconds. If 2+ confirmed players
  remain, a new game starts automatically with scores reset. If fewer than 2 remain, the
  room becomes dead.
- After an abandoned game, the room is dead immediately.
- A room may contain multiple games over its life. Each game has its own ID, roster, rounds,
  scores, and record.
- The room creator has no special authority after the announcement is signed.

## FR-6 — Round clock

- One round has a think phase, a reveal grace, a result pause, and then the next round.
- The round start time is the canonical `round-start` envelope's signed `createdAt`.
- The think clock starts at 20 seconds.
- Every distinct player's valid seal adds 10 seconds to the clock, up to a maximum of 60
  seconds from the round start time.
- Each seal's signed `createdAt` is used to order extensions. A seal that is signed after
  the deadline it would extend does not extend that deadline.
- If every player in the round roster has a valid seal, the think phase ends immediately at
  the latest valid seal's `createdAt`, even if that is before 20 seconds.
- Otherwise the think phase ends at the computed deadline.
- A seal created or received after the think phase is invalid for that round.
- At the end of the think phase, sealed players publish their reveals.
- A 5-second reveal grace collects and verifies reveals. A player who sealed but did not
  produce a valid reveal before the grace ends scores 0 for the round.
- The result is computed from the valid reveals and shown for a 5-second result pause.
- The next round starts after the result pause. If the game ended, the 10-second final pause
  applies instead.
- All times are absolute Unix milliseconds. The base's clock-skew tolerance applies.
- A client whose local clock is outside tolerance shows a visible warning; it does not
  silently misalign rounds.
- Peers may see slightly different message sets during relay delay. The signed envelopes
  and the record are the source of truth; a peer never invents a missing submission.

## FR-7 — Secret submissions and reveals

- A player's seal carries a commitment, not the word.
- `commitment = base64url(SHA-256(canonicalJson({ kind: "mmmm-seal", roomId, gameId, round, word, nonce })))`.
- `word` is the normalized word. `nonce` is 16 cryptographically random bytes encoded as
  base64url.
- A seal is accepted only when it is signed, its room, game, and round match, its author is
  in the round roster, and it was created during the think phase.
- A client accepts at most one seal per author per round. If several valid seals exist, the
  canonical one is the earliest `createdAt`; ties use the lower canonical envelope hash.
- The number of sealed players is public. The words are not.
- During the reveal grace, a sealed player publishes the `reveal` payload with its word and
  nonce.
- A reveal is accepted only when a canonical seal exists, the commitment matches, the word
  is a valid dictionary entry under FR-8, and the reveal belongs to the same room, game,
  and round.
- A reveal that arrives while the local client is still in its think phase is held and not
  shown until the reveal phase. This keeps clock skew from rejecting a faster peer's valid
  reveal.
- A reveal without a seal, a wrong nonce, a wrong word, a wrong round, or a duplicate is
  ignored.
- Every peer verifies every accepted reveal against its seal.
- A seal or reveal authored by a banned being is dropped by the base mesh and never enters
  the local game state.
- A player may not replace a seal or reveal after submission.
- Missing reveals are **lost in thought** and score 0 for the round.
- Words are rendered as escaped plain text. Markup, control characters, bidi overrides, and
  remote content are never rendered as active content.

## FR-8 — Word normalization, dictionary, and scoring

- Every room accepts only words that are entries in its pinned dictionary. A word outside
  the dictionary is not a valid submission.
- Membership is a validity rule, not a content policy. A broad dictionary still contains
  slurs and explicit words; excluding them requires a filtered dictionary artifact.
- The client normalizes the input, looks up the result in the pinned dictionary, and
  rejects a miss locally before publishing a seal. The word field stays editable and the
  rejection is visible.
- A peer re-checks every revealed word against the same dictionary. A reveal outside the
  dictionary is invalid even when its commitment opens the seal.
- The submitted value is NFKC-normalized, trimmed, and converted with Unicode default
  lowercasing.
- Internal whitespace is not allowed. The result must be a single token.
- The normalized token may contain Unicode letters, combining marks, decimal numbers,
  apostrophes, and hyphens. Curly apostrophes normalize to `'`.
- Zero-width characters, bidi controls, emoji, punctuation other than apostrophe and
  hyphen, and line breaks are rejected.
- The token must contain 1–32 Unicode code points. The character count for scoring is the
  number of Unicode code points in the normalized token.
- Dictionary entries are stored in the same normalized form. Membership is exact string
  equality after normalization; no stemming, plural folding, accent folding, or spell
  correction applies.
- Entries are lowercase words and may include inflected forms, regional spellings,
  apostrophes, and hyphens. Proper nouns, abbreviations, and entries containing digits are
  excluded.
- Two submissions match when their normalized forms are identical.
- Groups are keyed by normalized word.
- A player in a group of `n` players scores `(n - 1) × characterCount` for the round.
- A solo group scores 0.
- A player who did not both seal and reveal a valid dictionary word scores 0 for the round.
- Round scores accumulate for the game. Scores never go negative.
- There is no prompt, seed word, category, or chain between rounds. Every round is an
  independent free choice of one word. Words may repeat across rounds.
- There is no bonus for the most-matched word. The target check happens after all scores
  for the round are applied.

### Dictionary artifact

- A dictionary ID is `<language>-<digest>`, where `<language>` is a lowercase BCP 47
  primary language subtag and `<digest>` is the unpadded base64url SHA-256 of the
  canonical artifact bytes.
- The canonical artifact is UTF-8, one normalized entry per line, LF line endings, sorted
  by Unicode code point, with no byte-order mark, no empty lines, no duplicates, and a
  final LF.
- The artifact is immutable. Any change to its entries produces a new ID.
- A client may bundle the artifact or fetch it by ID. Bytes must hash to the ID before the
  dictionary is used. Any source is acceptable: the app bundle, HTTP, a seed, or a peer.
- A release bundles a current dictionary for one or more languages. A room pins the ID
  that was current when the room was created, so different releases can play together only
  when both hold that artifact.
- A client retains every verified artifact it has loaded and every artifact referenced by
  a record it stores. A client that lacks the pinned artifact does not join, seal, reveal,
  verify, or witness for that room or record.
- The seal form stays disabled until the pinned dictionary is loaded and verified. If it
  cannot be loaded, the room is read-only.
- A dictionary artifact must be at most 8 MiB uncompressed and 2 MiB compressed per
  language.

## FR-9 — Game and room records

- Each peer builds its own record of each game from the signed envelopes it received.
- A record contains:
  - the room announcement and immutable configuration;
  - the pinned dictionary ID;
  - the game-start envelope, game ID, and starting roster;
  - every accepted roster change and the round boundary where it applied;
  - every round's canonical round start, round roster, seals, reveals, normalized words,
    timing, and computed scores;
  - the final totals, winner or draw, and whether the game ended at target or was
    abandoned;
  - the record digest.
- The record digest is SHA-256 over the canonical JSON record body.
- A record may be incomplete if this peer missed traffic. It is still this peer's local
  record.
- Records are stored in IndexedDB and survive reloads. A dead room's records persist until
  site data is cleared or the user removes them.
- A record is not authoritative. It is evidence. Witness signatures attest that another
  peer verified it.
- The force graph uses recorded participants, including the in-progress game's recorded
  roster, to link rooms.
- A ban never deletes or rewrites an existing stored record. Records created after the ban
  never include the banned being.

## FR-10 — Lazy record witnesses

- A peer with a record MAY offer it for witness signatures after the game ends, or at a
  round boundary while the game is still live.
- The peer offers the record to one connected peer that has not signed it, not to every
  participant.
- The offer contains the room ID, game ID, record digest, compact summary, current witness
  signatures, body size, and chunk count.
- A recipient that needs the body requests it in bounded chunks. Each chunk and the offer
  are signed by their sender.
- The recipient verifies every signed envelope, every commitment, every reveal, the roster
  changes, the round rules, the dictionary membership of every revealed word, the scores,
  and the final result.
- If the record is valid, the recipient adds a witness signature over the domain-separated
  record digest and stores the record.
- After signing, the recipient forwards the offer to one other eligible peer that has not
  signed it. The request moves as a chain. It never fans out eagerly.
- If the record is invalid or incomplete, the recipient does not sign it, does not forward
  it, and may send a `record-decline` with a plain-language reason.
- A witness signature approves the assembled record digest. Participants may sign the
  same digest; their envelope authorship is authenticated separately.
- Witness signatures accumulate. A record with more witnesses is displayed as more
  corroborated, never as globally authoritative.
- The seed may relay record envelopes over WebRTC. It has an ephemeral being identity, but
  it never joins a game and never becomes a witness.
- A record body must be at most 512 KiB. An oversized record is not offered or accepted.
- Witness requests are rate-limited and bounded by the game's participant count.
- A banned being is never offered a record, and its witness signature is not accepted or
  counted as corroboration.

## FR-11 — Force-graph landing

- The MMMM landing page is a canvas force graph. Each circle is a room known from a live
  announcement or a local record.
- The graph is local. Two peers may see different graphs if they hold different records.
- Node states are distinct:
  - **waiting**: no game yet, fewer than 2 confirmed players;
  - **active**: a game is in progress or 2+ players are present;
  - **full**: confirmed roster equals `maxPlayers`;
  - **dead**: final, read-only, record-backed.
- A node's radius scales with its recorded participant count, bounded to a readable range.
- A link is created for each being recorded in both rooms. Links between the same pair of
  rooms MAY be rendered as one line whose width and attraction strength grow with the
  shared participant count.
- More shared participants produce more attraction.
- A collision force keeps at least a 5 CSS-pixel gap between room circles. The gap is never
  violated by the layout.
- Selecting a room opens its panel. An open room offers **join**. A full room explains that
  it is full. A dead room opens its records.
- The graph supports keyboard selection through a semantic room list. The canvas itself is
  not the only way to reach a room.
- The graph is absent from `/internet/`; the base landing page is unchanged.
- The graph survives room and record updates without reloading the page.
- Reduced-motion preferences stop continuous simulation and place nodes at their settled
  positions.

## FR-12 — Events

- Events are authored only by the connected seed. Peers cannot create, edit, or co-sign
  events.
- An event has a bounded identifier, a title, a description, a start time, and an end time.
- The seed reads its event list from a JSON configuration file at startup. The file path is
  `MMMM_EVENTS_FILE`, defaulting to `events.json` in the seed process working directory.
- The file contains at most 64 events. Each event ID is unique and 1–64 URL-safe
  characters. A title is at most 80 characters and a description at most 500 characters.
- Event times are absolute Unix milliseconds. `startsAt` must be before `endsAt`, and a
  window may not exceed 7 days.
- An absent, unreadable, or invalid event file produces no events and a seed log entry. It
  never invents or partially accepts malformed events.
- The seed sends a display-only `mesh-events` snapshot over WebRTC after authentication and
  at most once per minute. A client may request a fresh snapshot at most once per minute.
- A client accepts `mesh-events` only from its connected seed and validates every field and
  bound. Snapshot values never affect identity, routing, verification, scoring, or trust.
- The landing page shows upcoming and live events in a side panel with countdowns.
- Above the events panel, the landing shows a count of beings online. The count includes
  the active mask, expires with the base five-minute `PING` presence window, and is
  display-only.
- Ended events are removed from the upcoming list. A live event is labelled **live now**.
- Registration is local interest only. It is stored in the browser profile, never sent to
  another peer or the seed, and can be toggled at any time.
- Participation is simply being online during the event window. There is no check-in,
  attendance list, or central participation record.
- When no seed is connected, the event panel reads as unavailable. It never shows stale
  events as current.
- Events never create a room, reserve a slot, or change a room's capacity.

## FR-13 — Transport and envelope family

- MMMM game traffic uses the base signed envelope shape with `type: "MMMM"`.
- The payload kinds are exactly:
  - `room`
  - `roster`
  - `game-start`
  - `round-start`
  - `seal`
  - `reveal`
  - `game-end`
  - `record-offer`
  - `record-request`
  - `record-chunk`
  - `record-sign`
  - `record-decline`
  - `audio-state`
  - `audio-signal`
- Every game envelope is signed by its creator, carries the creator's public key, and is
  verified before use.
- Game envelopes travel only over WebRTC data channels, flood-once, with the base
  deduplication, replay, clock-skew, and expiry rules.
- Audio media travels directly between browsers over WebRTC. `audio-state` and
  `audio-signal` carry only presence and SDP/ICE connection mechanics; they never carry
  audio bytes.
- The seed is a headless relay for `MMMM` like any other envelope. It has an ephemeral
  being identity, but it never joins a room, seals, reveals, scores, or signs a record.
- Base WebSocket, HTTP, and bootstrap traffic never carry `MMMM`.
- The base relay cache carries `MMMM` envelopes with these TTLs:
  - `room`: fifteen minutes from `createdAt`;
  - `roster`: until the current round or game ends, plus two minutes;
  - `game-start`: until the game ends, plus ten minutes;
  - `round-start`, `seal`, `reveal`, `game-end`: until the round or game ends, plus five
    minutes;
  - record offers, requests, chunks, and signatures: ten minutes;
  - `audio-state` and `audio-signal`: the same MMMM relay window, with clients treating a
    state as stale after fifteen seconds.
- A large record is transferred in at most 64 KiB chunks and at most 512 KiB total. Every
  chunk is signed and addressed to the same record digest.
- `MMMM` traffic increments the base relay counters when forwarded, like any other valid
  signed envelope, but never appears in the base traffic log. Game diagnostics are separate
  and session-only.
- The game displays no IP addresses, SDP, ICE candidates, signatures, or public keys except
  the local witness identity needed for record verification, and the base's coarse
  `v4`/`v6`/`hidden` selected-path label for a direct room peer or the seed.
- The selected-path label comes from local WebRTC stats, is session-only, and is best effort.
  It never includes an address, port, hostname, SDP body, or candidate body. `hidden` covers
  mDNS and peer-reflexive candidates. It does not affect scoring, records, audio, or trust.
- The game uses the base's signed relay receipts on `PING`, `GOING`, and `MMMM` to show how
  messages from a room player reach this browser. Receipts are never added to `SIGNAL`. A
  player row with an open direct data channel reads `direct`; an indirect player reads
  `relay · via` up to three observed hops with a `+N` expansion for the rest. The seed is an
  ordinary hop. Paths are inbound, session-only, display-only, best effort, never used for
  routing, and never affect scoring, records, audio, or trust.
- Receipts are stripped before game envelopes enter a record or record digest, so different
  observed paths cannot split record consensus.
- Path observations follow the same privacy rule: no address, port, hostname, SDP body, or
  candidate body is shown. Intermediate relays learn the identities of other hops.
- Seed event snapshots use the separate unsigned `mesh-events` control frame, not `MMMM`.
- The base mesh drops every `MMMM` envelope authored by or addressed to a banned being
  under the base's FR-28. The game never receives, stores, relays, or scores it.

## FR-14 — Bounds and abuse resistance

- `maxPlayers` is 2–16. `pointsTarget` is 1–1,000.
- A round roster is at most `maxPlayers`.
- At most 512 room announcements, 512 roster claims, and 512 game records are retained per
  client. Oldest inactive entries evict first.
- A record body is at most 512 KiB and at most 64 chunks.
- A client accepts at most one room announcement refresh per room per 30 seconds per
  author.
- A client accepts at most one valid seal and one valid reveal per author per round.
- A client accepts at most one witness signature per author per record.
- A client accepts at most one `game-start` per room and game ID, and one `round-start` per
  room, game, and round, under the canonical tie-break.
- A client accepts at most one current `audio-state` per author per room and at most one
  audio peer connection per other player. Audio signaling is bounded by room capacity and
  dropped when the author is not in the confirmed roster.
- Words are limited by FR-8: they must be short dictionary entries. Control, bidi, markup,
  URL, and oversized input is rejected.
- A client renders no arbitrary HTML, remote image, link, or media embedded in game traffic.
  Room audio arrives as a WebRTC media track, never as a game payload.
- Room announcements and rosters are memory-only. Records are persistent. Game state is
  session-only.
- Duplicate, expired, malformed, or unauthorized game envelopes are dropped silently.
- A peer that advertises false membership is ignored by confirmed rosters and cannot
  change another peer's capacity or score.

## FR-15 — Failure and status

- The room always shows whether the mesh is live, connecting, or offline.
- A full room, a dead room, an unreachable room, a rejected seal, a missed reveal, a
  record verification failure, a clock-skew warning, an unavailable seed event list,
  microphone permission denial, a missing microphone, blocked audio playback, and an audio
  connection failure each produce a visible, plain-language notice.
- A local cancellation or an explicit leave does not produce an error.
- Invalid inbound traffic never produces user-facing error spam.
- Notices use the base's bottom-centre status surface and never block the game.
- Phase changes and results are announced to assistive technology.

## FR-16 — Accessibility and privacy

- The current round, clock, sealed count, and scoreboard are text, not colour alone.
- Countdowns are not announced every second.
- Focus moves only when the player acts or when a dialog opens and closes.
- Reduced-motion preferences remove graph motion and non-essential animation.
- The game fits a 320 px-wide viewport without horizontal page scrolling.
- Words become public when revealed. Seals are commitments, not encryption; a one-word
  space can be guessed from a commitment by a determined client.
- Nicknames, verification state, and local labels are never sent as game data.
- Event registration is local. No analytics, telemetry, or remote logging exists.
- Game records are local transcripts. Sharing a record to a peer is explicit, bounded, and
  limited to the witness chain.

## FR-17 — Room audio

- Room audio exists only when the room announcement's `audio` field is `true`.
- It is off by default, completely and separately for every player, on every join and
  reload. An audio room starts no playback and captures no microphone until the player
  invokes **enable audio**.
- Enabling audio is an explicit user gesture. It requests microphone permission, adds the
  local microphone to a room audio mesh, plays every connected audio peer, and shares the
  local microphone. If permission or the microphone fails, audio stays off.
- Mute is an action, not a setting. It disables the local microphone track while keeping
  the audio connections and playback live. The mute control is unavailable while audio is
  off.
- Turning audio off stops every local audio track, closes every audio peer connection, and
  removes all remote audio playback. Leaving the room, joining another room, switching
  masks, or room death does the same.
- Audio uses one WebRTC peer connection per pair of confirmed audio-enabled players. SDP and
  ICE exchange uses targeted, signed `audio-signal` envelopes. No audio media is sent to
  the seed or through any relay.
- A player publishes signed `audio-state` with `enabled` and `muted` when its state changes
  and at least once every five seconds while enabled. A state older than fifteen seconds is
  stale and does not keep a player in the audio list.
- The player with the lower canonical being ID offers the audio connection; the higher ID
  answers. A live offer also proves the sender has audio enabled.
- Turning audio off publishes `enabled: false` when the room is still reachable. A peer that
  receives this closes the corresponding audio connection immediately.
- Only confirmed room players may publish audio state or audio signals, or accept an audio
  connection. A peer outside the confirmed roster is ignored.
- A banned being is never an audio peer. Banning a player while audio is live closes that
  audio connection immediately.
- Audio is live only. It is never recorded, transcribed, uploaded, or included in a game
  record. Game records include the room's immutable `audio` flag but no audio envelopes.
- The room UI shows audio as off, starting, on, or muted; shows how many other audio peers
  are connected; and always explains that enabling audio uses the microphone.

## FR-18 — Local being bans

- The game inherits the base's browser-level ban list. A banned being is absent from this
  client's room panels, room rosters, round participants, scores, audio, and witness chains.
- A banned being is never a room peer, confirmed roster member, starter, seal or reveal
  author, score row, audio peer, or witness.
- If the banned being is in this client's active room when the ban is created, the client
  leaves the room immediately and shows a notice that names the ban. The room remains
  available to everyone else.
- If a banned being attempts to join a room this client is in, this client ignores it.
  Other players may still confirm it, and the room may split under FR-4 rather than admit
  the banned being to this client's roster.
- A ban never deletes or rewrites an existing record. That record remains readable evidence
  with its signed content. A participant row in a stored record may start a ban, but the
  record itself is not rewritten or hidden.
- New records and new witness chains never include a banned being. A record signed by a
  banned witness is not counted as corroborated by that witness for this client.
- The ban list is local. The game never transmits it, never includes it in a room payload,
  record, or witness offer, and never learns another peer's ban list.
- The game does not send or forward a targeted record offer, request, chunk, or signature
  to a banned being. The base cannot inspect opaque `MMMM` payloads, so the game applies
  this target check before publishing or relaying targeted record traffic.

---

# Visual User Stories

## VS-1 — The room graph

The MMMM landing page is a warm paper canvas. Room circles drift into place under a gentle
force layout. Open rooms have a visible ink ring; rooms in a live game carry a quiet accent
dot and their current round; full rooms are darker; dead rooms are faded, hollow circles.
Links are thin ink lines whose opacity and width grow with the number of shared recorded
participants. The selected room gets a stronger ring. The graph settles quickly and does
not move under the pointer when not dragged. A **rooms** list toggle exposes the same
information as a keyboard- and screen-reader-friendly list.

## VS-2 — The create-room dialog

When no open room is known after discovery, a quiet modal appears over the graph: **start a
room**. It asks for **players** (default 4, 2–16) and **points to win** (default 25,
1–1,000), plus an unchecked **offer a live audio channel** toggle. A short line explains
that the creator is not a host, that configuration cannot change including the word list,
and that audio never starts automatically. **create room** publishes the room and opens it.
**not now** dismisses the dialog and reveals the graph and event panel. The dialog does not
trap focus, and Escape dismisses it. It appears automatically at most once per landing load.

## VS-3 — The events panel

Above the panel, a quiet line reads **N beings online**. The count follows the base `PING`
presence window and includes the active mask; it is a status, not a roster. A narrow side
panel lists **upcoming events**. Each event shows its title, a short
description, a live countdown to the start, and a **register** toggle. A live event reads
**live now** with a countdown to the end. Registration is local and styled as quiet
interest, not a ticket. When no seed is connected, the panel says **event list unavailable**
and offers no stale events. On a phone the panel becomes a bottom sheet.

## VS-4 — The room panel

Selecting a room opens a quiet paper panel. It shows the room's emoji and words, state,
capacity, points target, audio availability, and current players. An open room offers
**join**. A full room says **full** and offers no join action. A dead room shows **dead** and
opens its records. An audio room explains that audio stays off until the player enables it
after joining. A waiting room explains that a game starts automatically at 2+ players.
Current game rounds and witness-signed records are linked from the panel. Each player row
shows `direct` when this client has an open direct WebRTC data channel to that player,
otherwise `relay` when the player is reachable through relayed roster claims. A direct row
may add the coarse `v4`, `v6`, or `hidden` path family. The local player's row has no
connection-path label.

## VS-5 — The round

The room view shows **round 4 · 38s** above a large empty word field labelled **your word**.
The sealed count reads **3 of 4 minds**. After sealing, the field becomes **sealed · waiting
for the room**. When the round ends, every revealed word appears at once with its player's
short identifier and local nickname. Matching groups are grouped together. Each player's
round points are shown as **matches × characters**. Missing reveals read **lost in
thought**. The clock is text, never a colour-only bar.

## VS-6 — The final board

When a player reaches the target, the room shows **game over**, the winner or **draw**, and
every player's total. The board also shows each player's match count and best word. A
10-second line counts down to the next game. If fewer than 2 players remain, the room reads
**dead** and offers its records.

## VS-7 — Records and witnesses

A game record opens as a quiet transcript: room configuration, game ID, roster changes,
rounds, seals, revealed words, scores, and final result. A witness line reads **2 witnesses**
and lists the local identities that signed it. A **request witness** action offers the
record to one connected, not-yet-signed peer. The interface never claims global truth; it
says **locally verified** and **witnessed by**.

## VS-8 — Failures

Failures use the base's bottom-centre status notice: **This room is full.**, **This room is
dead and cannot be joined.**, **That word is not in the room's word list.**, **This room
uses a word list this release does not have.**, **The thinking window closed before your
word arrived.**, **Your seal did not reveal. The round scored you zero.**, **This record
did not verify.**, and **The seed event list is unavailable.** Each explains the cause and
the next step. They never cover the word field or block the next round.

## VS-9 — Phone and reduced motion

On a phone the graph fills the upper screen, the room list and event panel become bottom
sheets, and the round view stacks vertically. The word field stays reachable above the
keyboard. Dead rooms and full rooms remain distinguishable by shape, label, and opacity.
Reduced-motion preferences place the graph at rest and remove the drift.

## VS-10 — Room audio

In an audio room, a quiet strip above the waiting or round view reads **audio off** with an
**enable audio** button and the line "Hear and speak with the room. Nothing starts until you
enable audio." Enabling shows **audio on** in the room's accent, how many audio peers are
connected, a **mute** action, and **turn off**. Muting reads **audio on · muted** and changes
the action to **unmute**; playback continues. Turning audio off returns the strip to **audio
off** and stops every microphone track. When a text-only room is selected, the panel says
**text only** and no audio strip appears.

## VS-11 — Banning in a room

A player's row in the room panel and the being panel offer **ban being** with the same
confirmation as the base. Confirming removes the player from the room view immediately. If
the banned player was in this client's active room, the client returns to the landing page
with the notice **Banned. You left the room.** The room stays in the graph for everyone
else. A banned player who tries to join later is never shown in this client's roster, and
the room may split rather than include them.

---

# Wire Format

All game messages use the base envelope:

```text
Envelope {
  v: 1,
  type: "MMMM",
  author: <canonical being id>,
  publicKey: <raw P-256 public key>,
  createdAt: <Unix ms>,
  payload: { type: "MMMM", game: <game body below> },
  signature: <raw P-256 signature>
}
```

Identifiers are canonical 15-character base64url encodings of 88-bit values. Commitments,
nonces, and digests are base64url. Unknown fields, unknown envelope payload types, and
unknown game kinds are rejected at the boundary.

## Room

```text
game: {
  kind: "room",
  roomId: <canonical id>,
  maxPlayers: <integer 2..16>,
  pointsTarget: <integer 1..1000>,
  audio: <boolean>
}
```

`audio` is an immutable room capability, not a live state. `false` means text-only; `true`
means the room offers an audio channel that every player must still enable explicitly.

## Roster

```text
game: {
  kind: "roster",
  roomId: <canonical id>,
  gameId: <canonical id or null>,
  round: <non-negative safe integer or null>,
  players: <array of canonical being ids, including self>,
  observedAt: <Unix ms>
}
```

## Game start

```text
game: {
  kind: "game-start",
  roomId: <canonical id>,
  gameId: <canonical id>,
  players: <array of canonical being ids>,
  startedAt: <Unix ms>
}
```

## Round start

```text
game: {
  kind: "round-start",
  roomId: <canonical id>,
  gameId: <canonical id>,
  round: <non-negative safe integer>,
  players: <array of canonical being ids>
}
```

## Seal

```text
game: {
  kind: "seal",
  roomId: <canonical id>,
  gameId: <canonical id>,
  round: <non-negative safe integer>,
  commitment: <base64url SHA-256>
}
```

## Reveal

```text
game: {
  kind: "reveal",
  roomId: <canonical id>,
  gameId: <canonical id>,
  round: <non-negative safe integer>,
  word: <normalized word>,
  nonce: <base64url 16 bytes>
}
```

## Game end

```text
game: {
  kind: "game-end",
  roomId: <canonical id>,
  gameId: <canonical id>,
  reason: "target" | "abandoned",
  scores: <array of { beingId, total }>,
  winner: <canonical being id or null for a draw or abandonment>
}
```

## Record offer, request, chunks, signatures

```text
game: {
  kind: "record-offer",
  roomId: <canonical id>,
  gameId: <canonical id>,
  digest: <base64url SHA-256>,
  summary: {
    startedAt: <Unix ms>,
    endedAt: <Unix ms>,
    players: <array of canonical being ids>,
    scores: <array of { beingId, total }>,
    winner: <canonical being id or null>
  },
  signatures: <array of { author, signature }>,
  bodySize: <safe integer>,
  chunkCount: <safe integer>,
  target: <canonical being id>
}

game: {
  kind: "record-request",
  roomId: <canonical id>,
  gameId: <canonical id>,
  digest: <base64url SHA-256>,
  target: <canonical being id>
}

game: {
  kind: "record-chunk",
  roomId: <canonical id>,
  gameId: <canonical id>,
  digest: <base64url SHA-256>,
  index: <safe integer>,
  count: <safe integer>,
  data: <base64url chunk>,
  target: <canonical being id>
}

game: {
  kind: "record-sign",
  roomId: <canonical id>,
  gameId: <canonical id>,
  digest: <base64url SHA-256>,
  signature: <base64url P-256 signature over "mmmm-record:v1\n" + digest>,
  target: <canonical being id>
}

game: {
  kind: "record-decline",
  roomId: <canonical id>,
  gameId: <canonical id>,
  digest: <base64url SHA-256>,
  reason: <bounded plain-language string>,
  target: <canonical being id>
}
```

## Audio state and signalling

```text
game: {
  kind: "audio-state",
  roomId: <canonical id>,
  enabled: <boolean>,
  muted: <boolean>
}

game: {
  kind: "audio-signal",
  roomId: <canonical id>,
  target: <canonical being id>,
  transferId: <1..64 URL-safe characters>,
  signal: "offer" | "answer",
  sdp: { type: "offer" | "answer", sdp: <bounded SDP text> }
}

game: {
  kind: "audio-signal",
  roomId: <canonical id>,
  target: <canonical being id>,
  transferId: <1..64 URL-safe characters>,
  signal: "ice",
  candidate: { candidate: <bounded ICE text>, sdpMid?, sdpMLineIndex?, usernameFragment? }
}
```

`audio-state` is broadcast at most once per five seconds per enabled player and is stale
after fifteen seconds. `audio-signal` is addressed to one confirmed player and is ignored by
every other recipient. The lower canonical being ID of an audio-enabled pair creates the
offer; the higher ID answers. SDP and ICE are connection mechanics, never media bytes.

## Seed event snapshot

The seed sends this as a `mesh-events` control frame over WebRTC, not as an `MMMM` envelope:

```text
{
  type: "mesh-events",
  generatedAt: <Unix ms>,
  events: [
    {
      id: <1..64 URL-safe characters>,
      title: <1..80 characters>,
      description: <0..500 characters>,
      startsAt: <Unix ms>,
      endsAt: <Unix ms>
    }
  ]
}
```

---

# Implementation Status

- `/internet/` serves the complete base.
- `/mmmm/` serves the playable game: force-graph landing, create/join room flow, optional
  opt-in room audio, automatic games, sealed rounds, scoring, records, witness signatures,
  seed events, and dead rooms.
- `docs/mmmm/IMPLEMENTATION_DECISIONS.md` records the implemented constants and protocol
  decisions.

# Open Questions

None. The game spec is ready for implementation.
