# MMMM — Massively Multiplayer Mind Meld

**Status:** canonical game specification. The base product is specified in
[`docs/internet/SPEC.md`](../internet/SPEC.md); this file specifies the game built on it.
The implementation at `/mmmm/` covers rooms, the world-map landing, automatic games,
sealed rounds, scoring, records, witness signatures, seed events, and dead rooms.

---

# Objective

MMMM is a permissionless, real-time word-matching game for rooms of beings.

> No prompt. One word. Everyone at once.

Players in a room seal one word each. When the round ends, the words reveal together and
every peer verifies every hash. The revealed words hold for five seconds; then the next
round begins and the finished round moves down into the game's visible history. A round
needs at least two submitted words; if fewer than two players submit for five minutes, the
game ends and the room empties. A player scores once for every other player who chose the
same word, multiplied by the number of characters in that word. Games end when a player
reaches the room's points target. Rooms keep records of the games played in them, and dead
rooms become the archive of the network.

The game is good-faith. It guarantees that honest clients share a rule set and can verify
one another's signed submissions. It does not claim Byzantine consensus, a global
leaderboard, or protection against a modified client.

## Axioms

- **The world map is never complete.** It is a local, partial view assembled from the
  records and presence a client happens to hold. No client, seed, or network-wide index can
  enumerate every being, room, match, or game. Missing data means “not observed here,” never
  “does not exist.”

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
| **Lone room** | A room with exactly one confirmed player. |
| **Full room** | A room whose confirmed roster has reached `maxPlayers`. |
| **Split room** | A child room created when a full room's game ends. Two children keep the parent's audio and dictionary, divide its roster, add two capacity slots each, and double the points target. |
| **Game** | One run in a room, from a confirmed roster of 2+ to the points target, a round timeout, or room death. |
| **Round** | One seal, reveal, and score cycle. |
| **Round history** | The visible, newest-first list of rounds in the current game, with the current round at the top and completed rounds below it, including their revealed words and points. |
| **Round timeout** | A round that has fewer than 2 valid seals for 5 minutes after its canonical start. It ends the game and empties the room. |
| **Dictionary** | The content-addressed, immutable list of words a room accepts. |
| **Seal** | A private commitment to one normalized word. |
| **Reveal** | The word and nonce that open a seal. |
| **Match** | Another player who revealed the same normalized word. |
| **Confirmed roster** | The mutually agreeing set of players a peer can verify in a room. |
| **Starter** | The confirmed player with the lowest canonical being ID. It coordinates game and round starts; it has no scoring or record authority. |
| **Dead room** | A room with no beings left, or a room that has had a game and later had fewer than 2 players left. A dead room is read-only and final, and it is not drawn on the world map. |
| **Record** | A peer's local transcript of a game, assembled from signed envelopes. |
| **Witness signature** | A peer's signature approving a record after verification. |
| **Event** | A seed-authored flash mob with a time window. |
| **Audio room** | A room whose immutable configuration offers an optional live audio channel. |
| **Audio channel** | A session-only, opt-in live voice mesh among confirmed players in an audio room. It is always off until each player enables it. |
| **Banned being** | A being banned on this browser under the base's local ban policy. |

---

# User Stories

## US-1 — I land on the world map

As anyone arriving at MMMM, I want to see every being and room as a living world, so that I
can understand the network at a glance and join a room.

**Acceptance criteria**

- The MMMM landing page is an endless, pannable canvas world map. Each green-blue circle is
  a being; rooms are large circles that can hold beings.
- Online beings are filled and pulse gently; offline beings are hollow.
- A gray link joins each pair of beings with recorded matching points. Line width, opacity,
  and attraction grow with the sum of the points each earned from matching the other across
  every local record and completed-round receipt.
- A room holds its confirmed players inside while they remain in the room. Members cannot
  leave the rim; outsiders are repelled by the rim and cannot pass through.
- Rooms are pulled by the external attractions of their members, so occupants can tug a
  room in different directions.
- Waiting, active, and full rooms are visually distinct without relying on colour
  alone.
- A room with no beings left is dead and is not drawn. A dead room never returns to the
  canvas, even when it hosted games. The concluded games remain on the canvas through the
  record-backed beings and the links between them.
- The map never allows two bodies to overlap, keeping at least a 5 CSS-pixel gap.
- Selecting a room opens its panel: identifier, game state, configuration, current players,
  and either a join action or its records. Selecting a being opens its full card.
- While a room is open, its panel is a drawer that slides in over the world map from the
  right and covers two thirds of the map width. A vertical **minimize** tab on the drawer's
  left edge collapses the room to a 300px rail, giving the rest of the map back; the tab
  reads **expand** while the room is minimized. Narrow screens show only the room while it
  is open; leaving the room restores the map.
- A semantic room list and the room player lists expose rooms and beings to assistive
  technology.
- The `/internet/` landing page keeps its existing board and is not replaced by this map.


## US-2 — I am placed in a room automatically

As anyone arriving, I want the client to find a room for me, so that I can play without
choosing a room or filling in a form first.

**Acceptance criteria**

- After initial discovery, if this peer knows an open room with at least one live claimant,
  the client joins the open room with the fewest participants automatically.
- If no such room exists, the client creates a five-player room automatically, publishes its
  signed announcement, and opens it as its first player.
- An automatic room uses the default points target and offers the live audio channel.
  Audio still starts only when each player enables it.
- Automatic entry happens at most once per landing load. An explicit leave does not
  immediately re-enter a room.
- A room that stays lone for the settle window looks for another open room automatically. A
  room with 2+ players is preferred; when only lone rooms remain, the lowest room ID stays
  as the anchor and higher room IDs move to it, so two lone clients cannot trade rooms.
- Full rooms, dead rooms, and rooms with no live claimant are never selected automatically.
- The manual **create a room** and **join** actions remain available.
- The create-room dialog does not open automatically; the persistent **create a room**
  action opens it.

## US-3 — I create a room

As anyone, I want to create a room with a capacity and a points target, so that a game can
form around my rules.

**Acceptance criteria**

- Creating a room generates a fresh 88-bit room ID and a signed room announcement.
- Defaults are 5 players and 15 points, with the room audio channel offered. The creator
  can switch it off before creating the room.
- The points field follows the capacity ladder until the creator types a custom value:
  5 players suggests 15, 7 suggests 30, 9 suggests 60, 11 suggests 120, 13 suggests 240, and
  15 suggests 480.
- The creator chooses an odd `maxPlayers` from 5 to 15 and a `pointsTarget` within the
  allowed bounds. Odd capacity makes a full room splittable up to 13; a 15-player room is
  allowed but cannot split within the 16-seat ceiling.
- The creator chooses whether the room offers an audio channel. The choice is immutable
  like the rest of the configuration; changing it requires a new room.
- Every room pins the creator's current dictionary in its immutable configuration. The
  creator does not edit the list or choose individual entries; a different dictionary
  requires a new room.
- Configuration is immutable. Changing capacity, target, audio availability, or dictionary
  requires a new room.
- The creator is not a host after creation. It has no special join, start, end, or record
  authority, including over audio.
- The room appears on the world map as waiting until 2+ players are confirmed.
- No account, image, voice note, or profile is involved.

## US-4 — I join a room

As a player, I want to join an open room and leave my current room cleanly, so that I can
play without juggling membership.

**Acceptance criteria**

- After discovery the client joins the least-populated open room automatically, or creates
  a five-player room when no open room has a live claimant.
- Joining an open room connects me to its players and adds me to its roster for the next
  round.
- I am an active player in at most one room at a time. Joining another room leaves my
  current one.
- On a wide screen the world map remains visible and interactive while I am in a room; the
  room is a panel beside it, and I can create another room or pick an open room from the map
  without leaving the map first. On a narrow screen the room takes the whole viewport; leaving
  the room restores the map.
- An explicit leave returns me to the open world and does not immediately auto-join another
  room. Creating or joining another room is itself an exit from the current room.
- A reload rejoins the room my active being was in before the reload while that room is still
  open, even when automatic entry would otherwise choose another room. A full room accepts
  back a being it still lists, and a room with no live claimant is resumed only while its
  announcement is recent.
- A reload during a game rebuilds the current game from the signed traffic still available.
  The rejoining being keeps its room; if its seat must be confirmed again, it enters the
  next round at 0 points.
- A seal made before a reload can be republished and revealed in the same round. The saved
  word and nonce stay in tab-local browser storage, are never sent before the reveal, and are
  cleared when the round ends.
- An explicit leave, room death, an unreachable announcement, or a room that filled without
  this being's seat clears the remembered room.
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

## US-6 — A round needs two words and ends when everyone submits or time runs out

As a player, I want a round to move quickly when everyone is ready and to bound waiting
when someone is not, so that the game keeps its rhythm and never closes on a single word.

**Acceptance criteria**

- A round starts with a 20-second clock.
- Each distinct player's valid seal adds 10 seconds to the clock, up to a 60-second maximum
  from the round start.
- If every player in the round roster has sealed, the think phase ends immediately, even
  before 20 seconds.
- If the clock reaches its deadline and at least 2 players have sealed, the think phase ends
  with any missing answers counted as no-answer.
- The think phase never ends with fewer than 2 valid seals. If the clock reaches its
  deadline with 0 or 1 seals, the phase stays open.
- When a second valid seal arrives after the clock has expired but before the five-minute
  timeout, the think phase ends immediately. The late seal does not restart the clock or
  extend the expired deadline.
- A round that still has fewer than 2 valid seals 5 minutes after its canonical start ends
  the game by timeout.
- The word field accepts one word for the round. After submission it becomes sealed and
  does not accept a replacement until the next round.
- Words reveal together when the think phase ends. A reveal that arrives during the reveal
  window is verified and shown as soon as it verifies.
- The reveal board, including the round result as it forms, stays on screen for 5 seconds
  after the think phase ends. The next round starts when those 5 seconds end, unless the
  game ends.
- A player who sealed but did not reveal before the 5 seconds end scores 0 for the round.
- When the next round starts, the completed round moves down into the game's round history.
  The current round stays at the top. Each completed round is separated from the others and
  shows its round number, revealed words, and round points.
- The round history covers the current game. It starts empty with each new game and remains
  visible through the final board; completed games remain in the room's records.

## US-7 — I submit secretly

As a player, I want only hashes exchanged until the reveal, so that nobody can copy or
pressure me before the round ends.

**Acceptance criteria**

- On submission, I send a commitment to my normalized word and a random nonce.
- Before a seal is published, the client checks the word against the room's dictionary and
  refuses an unknown word with a visible explanation.
- The word itself is not sent until the reveal window.
- One valid seal per player per round is accepted.
- At reveal, I send the word and nonce. Every peer verifies that the hash matches and that
  the word is in the same dictionary.
- A reveal without a matching seal, a wrong nonce, a wrong room, a wrong game, a wrong
  round, or a word outside the dictionary is ignored.
- A seal or reveal that arrives too late is dropped and, when local, explained.
- Words render as escaped plain text, never markup.

## US-8 — I score when beings meet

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

## US-9 — The game ends at the target or a round timeout

As a player, I want the game to end as soon as someone reaches the room's target, and to
stop when a round cannot get two words, so that the finish is decisive and the room does not
hang.

**Acceptance criteria**

- After a round's scores are applied, if at least one player has reached the target, the
  game ends immediately. No further rounds are played.
- The winner is the player with the highest total. If two or more players tie for the
  highest total, the game is a draw.
- The final record shows every player's total and the winner or draw.
- The game's round history stays visible with the final scoreboard.
- A round timeout ends the game as abandoned with no winner, even when no player reached the
  target.
- On a timeout, every client in the room leaves and returns to the world map. There is no
  final pause or rematch. No player is automatically placed in another room. The room
  becomes dead and keeps its records.
- A game that ends at the target shows the final scoreboard for a short pause.
- If the room was full and can split, it splits into two child rooms with two more capacity
  slots and double the points target after the final pause. The parent room becomes dead.
- Otherwise, if 2+ confirmed players remain, a new game starts automatically with scores
  reset.
- If fewer than 2 remain, the room becomes dead after a 30-second exit grace that lets a
  reloading or briefly disconnected peer return.

## US-10 — A dead room keeps its record

As anyone, I want dead rooms to remain available with their game history, so that the network
has a memory.

**Acceptance criteria**

- A room becomes dead when no being remains in it, and a room that has had at least one game
  also becomes dead when its confirmed roster later drops below 2.
- Dead is final. A dead room cannot be joined, revived, or reused for a new game.
- A dead room keeps every game record this peer holds for it.
- A dead room is not drawn on the world map. The games played there remain on the canvas
  through the record-backed beings and the links between them.
- A room that has never had a game and still has a player is waiting, not dead.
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
- The world map uses records, including an in-progress game's recorded participants, to
  draw being-to-being links.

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
  round timeout and its forced room exit, a record verification failure, an unavailable
  seed event list, and a clock-skew warning are all visible.
- A dead link is not applicable: every completed round produces a result, even when nobody
  matches. A timeout ends the game before the round completes and is shown as an
  abandonment, not as a round result.
- A round result is never silently removed. A timeout explains that the game ended because
  fewer than 2 players submitted a word.
- Notices are announced to assistive technology, do not block play, and remain readable for
  at least four seconds.
- Malformed, duplicate, expired, or unauthorized traffic is dropped silently. It is not a
  user action and must not produce error spam.
- A failed action leaves the player able to retry in the next round or room.

## US-14 — I can play on a phone and with assistive technology

As anyone, I want the world map and game to work on a phone and with a keyboard or screen
reader, so that the game is not limited to a desktop pointer.

**Acceptance criteria**

- The world map fits a narrow viewport without horizontal page scrolling.
- A narrow screen shows one surface at a time: the world map on the landing and only the
  open room while a room is active. Leaving the room restores the map, recentered on you.
- A semantic room list exposes every room, its state, and its join or record action.
- Room player lists open the same being cards as the canvas.
- A selected room panel, a being card, the create-room dialog, and the event side panel are
  keyboard operable and focus-managed.
- Phase changes and results are announced with a polite live region. Countdowns do not
  announce every second.
- The round history is a labelled list of this game's rounds, current first and completed
  rounds newest first. The two most recent completed rounds stay visible; older rounds fold
  behind an expandable control. Expanding or collapsing it does not steal focus or reset the
  player's scroll position.
- Meaning never depends on colour alone.
- Reduced-motion preferences stop ambient drift, blinking, and non-essential animation.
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
- A newly created room uses an odd `maxPlayers` from 5 to 15 inclusive. The default is 5.
  It counts the creator and every other player. The parser still accepts 2–16 from older
  clients; a room with an even limit or fewer than five seats plays normally but does not
  split. A fifteen-seat room also cannot split because the 16-seat protocol ceiling leaves
  no room for two extra child seats; thirteen is the highest parent capacity that can split.
- `pointsTarget` is an integer from 1 to 1,000 inclusive. The default is 15.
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
- Room announcements are held in memory and are never written to IndexedDB. A client
  remembers the last room its active being joined in browser-local storage, keyed to that
  being. The memory is an identifier, is never announced or relayed, and is cleared by an
  explicit leave, room death, or a failed or expired resume. On page load the client
  prefers the remembered room for a bounded wait, rejoins it before automatic entry, and
  falls back to automatic entry when the room is dead, full without the being's seat, or no
  longer announced.
- A room with no game yet and at least one confirmed player is **waiting**.
- A room whose confirmed roster has reached `maxPlayers` is **full**.
- A room with no confirmed players is **dead**, even if it never had a game.
- A room that has had a game and later has fewer than 2 confirmed players is **dead**.
- Dead is final. A dead room is represented by records, not by a live announcement, and it
  is not drawn on the world map.

## FR-3 — Room capacity and honest fullness

- A peer accepts at most `maxPlayers - 1` room peers.
- Once a peer is connected to that many room peers, it refuses additional room
  connections. It does not add the requester to its roster.
- A peer may advertise membership in a full room. Honest peers do not confirm the
  advertisement, do not count it toward capacity, and do not include it in the game roster.
- A full room is not open. A dead room is not open. Every other announced room is open.
- Automatic entry never selects a dead room or a room with no live roster claimant. A dead
  room's records remain listed locally, but the room cannot be joined or revived.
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
- A player who stops confirming keeps their game seat for a 30-second exit grace and can
  still be named in rounds during it. If they reconfirm inside the grace, play continues as
  if they had not left. Once the grace expires, the ordinary leaver rule applies at the next
  round boundary.
- A rejoining client does not start another game while fresh live claims from the confirmed
  roster name an existing game. It rebuilds the game from available `game-start` and
  `round-start` traffic, or adopts the current game from a live `round-start` when the
  original start is no longer available. A live claim from a being outside the confirmed set
  never vetoes a start.
- Game traffic received for a known room before the client joins it is kept in a bounded
  per-room buffer and replayed after joining. The buffer is limited to a small number of
  rooms, envelopes, and bytes, expires after fifteen minutes, and replays only traffic whose
  game ID a confirmed claim names. This lets a fresh join rebuild an in-progress game that
  started before the client entered the room.
- A round that started before the client rejoined is neither finalized nor timed out by the
  rejoining client. The peers present for its start enforce the round rules.
- If the confirmed roster drops below 2 during a game, the game ends as abandoned after the
  30-second exit grace and the room becomes dead. A peer that reconfirms inside the grace
  keeps the game alive.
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
- If the confirmed roster drops below 2 during a game, the game ends as abandoned after the
  30-second exit grace. No winner is declared for that game.
- A round that has fewer than 2 valid seals for 5 minutes after its canonical round start
  ends the game as abandoned. No winner is declared.
- A timeout empties the room immediately. There is no final pause or rematch. Every client
  leaves the room and returns to the world map, automatic entry is not re-armed, no player
  is placed in another room, and the room becomes dead with its records.
- After a normal game end, the final board is shown for 10 seconds. If the room was full and
  can split, it splits into two child rooms after the pause and the parent becomes dead.
  Otherwise, if 2+ confirmed players remain, a new game starts automatically with scores
  reset. If fewer than 2 remain, the room becomes dead.
- After an abandoned game, the room is dead immediately.
- A room may contain multiple games over its life. Each game has its own ID, roster, rounds,
  scores, and record.
- The room creator has no special authority after the announcement is signed.

## FR-6 — Round clock and timeout

- One round has a think phase, a 5-second reveal-and-result window, and then the next round.
  A round that times out ends the game instead.
- The round start time is the canonical `round-start` envelope's signed `createdAt`.
- The think clock starts at 20 seconds.
- Every distinct player's valid seal adds 10 seconds to the clock, up to a maximum of 60
  seconds from the round start time.
- Each seal's signed `createdAt` is used to order extensions. A seal that is signed after
  the deadline it would extend does not extend that deadline.
- If every player in the round roster has a valid seal, the think phase ends immediately at
  the latest valid seal's `createdAt`, even if that is before 20 seconds.
- If at least 2 players have sealed, the think phase ends at the computed deadline when not
  everyone has sealed.
- The think phase never ends with fewer than 2 valid seals. If the computed deadline passes
  with 0 or 1 seals, the phase stays open.
- When a second valid seal arrives after the computed deadline but before the five-minute
  timeout, the think phase ends immediately. The late seal does not restart the clock or
  extend the expired deadline.
- A round that still has fewer than 2 valid seals 5 minutes after its canonical round start
  ends the game by timeout under FR-5. The timeout is measured from the same round start as
  the think clock and is never extended by seals.
- A client that rejoins a room does not apply the round timeout to a round whose canonical
  start predates its rejoin. The peers present for the start enforce the timeout; if they are
  gone, the ordinary roster-drop abandonment applies.
- A seal created or received after the think phase is invalid for that round.
- At the end of the think phase, sealed players publish their reveals.
- A single 5-second reveal-and-result window starts when the think phase ends. It collects
  and verifies reveals, shows the revealed words as they arrive, and shows the round result
  as it forms.
- The window closes 5 seconds after the think phase ends. A player who sealed but did not
  produce a valid reveal by then scores 0 for the round. The round result is final when the
  window closes.
- The next round is due when the window closes. If the game ended, the 10-second final pause
  applies instead.
- The room view keeps a visible round history for the current game. The current round is at
  the top; each completed round moves down into the history when the next round starts.
  Completed rounds are separated and labelled by round number, with their revealed words
  and round points. Only the two most recent completed rounds stay unfolded; older rounds
  fold behind a labelled expand control that starts collapsed with each game. The history
  starts empty with each new game and remains visible through the final board.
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
- During the reveal window, a sealed player publishes the `reveal` payload with its word and
  nonce.
- A reveal is accepted only when a canonical seal exists, the commitment matches, the word
  is a valid dictionary entry under FR-8, and the reveal belongs to the same room, game,
  and round.
- A reveal that arrives while the local client is still in its think phase is held and not
  shown until the reveal window. This keeps clock skew from rejecting a faster peer's valid
  reveal.
- A reveal without a seal, a wrong nonce, a wrong word, a wrong round, or a duplicate is
  ignored.
- Every peer verifies every accepted reveal against its seal.
- A seal or reveal authored by a banned being is dropped by the base mesh and never enters
  the local game state.
- A player may not replace a seal or reveal after submission.
- A local seal may be kept in tab-local browser storage for the current room, game, and
  round. After a reload it may republish the same commitment and reveal in the same round.
  The word and nonce are never sent before the reveal and are cleared when the round ends,
  the game ends, or the client leaves the room.
- Missing reveals are **lost in thought** and score 0 for the round.
- Words are rendered as escaped plain text inside bidirectional isolation. Markup, control
  characters, bidi overrides, and remote content are never rendered as active content.
- Every word box wraps long tokens so a submitted word cannot widen the layout.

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
- Default-ignorable code points, variation selectors, and enclosing marks are rejected even
  though they are combining marks. This keeps invisible and emoji-like sequences out of an
  approved word.
- An input longer than 256 UTF-16 units is rejected before NFKC normalization. This is a
  generous bound for decomposed scripts and stops an oversized reveal payload from
  reaching normalization work.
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
- A completed round is also persisted immediately as a local **round receipt**, before the
  game ends. The receipt is keyed by room, game, and round and carries the round roster,
  seals, reveals, and scores. It is local evidence, not a new wire message or witness-
  signed object.
- Round receipts survive reloads, abandonment, timeouts, and later record eviction. The
  world map derives being history, pair history, and closeness from local receipts and game
  records, counting every game and round once. A final game record is not required for a
  completed round to count.
- The current unfinished round has no receipt and contributes nothing until it completes.
- Storing a final game record backfills any missing receipts for its rounds. The final
  record remains the complete game transcript.
- Every round's body seals and reveals are re-checked against the signed envelopes for that
  round. A body word must already be normalized, a body seal or reveal must match its
  signed counterpart, and every signed seal or reveal present must appear in the body. A
  round with no retained envelopes is checked only for canonical words and internal score
  consistency.
- A record rejects duplicate round numbers, more than one seal for an author in a round,
  and more than one reveal for an author in a round.
- A record may be incomplete if this peer missed traffic. It is still this peer's local
  record.
- Records are stored in IndexedDB and survive reloads. A dead room's records persist until
  the local archive bound evicts the oldest, site data is cleared, or the user removes them.
- A record is not authoritative. It is evidence. Witness signatures attest that another
  peer verified it.
- The world map uses recorded participants, including the in-progress game's recorded
  roster, to draw being-to-being links.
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

## FR-11 — World map

- The MMMM landing page is a canvas world map. It is endless, pannable, and zooms with the
  wheel or a pinch. The camera starts centered on this client's own being, and a recenter
  control returns the camera to it. When the map regains focus after being hidden, such as
  when a narrow-screen room closes, the camera recenters on this client's being. On a
  coarse-pointer device, returning from another app or tab also recenters the map. Both
  cases keep the current zoom level.
- The map is local. Two peers may see different maps if they hold different records, round
  receipts, or presence. A fresh browser sees only itself, live rooms, and currently online
  beings. A completed round held locally contributes to its pair history even when the game
  never reaches a final record.
- A being is drawn for every being in the base five-minute presence window, every confirmed
  member of a live room, every participant in a local record or completed-round receipt, and
  this client itself. Online strangers with no history appear as isolated circles. Beings
  that declare themselves untrustable, including the seed, are excluded.
- A being's circle has a constant radius. **Online** means this client, fresh base presence,
  or confirmed membership in a live room: the circle is filled and pulses gently.
  **Offline** means known only from local records or receipts: the circle is hollow. Names
  appear on hover or selection, and selecting a being opens its full card.
- A gray link joins two beings when both appear in a local record or receipt-backed round
  and matched at least once. The pair weight is the sum, across every locally held record,
  receipt, and round in which they revealed the same normalized word, of both players'
  stored points earned from that match. Games and rounds with the same room, game, and round
  ID count once. The link's width, opacity, and spring strength grow with a log-scaled
  weight, so one long history does not swallow the map.
- Hovering a link highlights it, names the pair, and shows its shared points. Selecting a
  link opens a connection card with both beings, their games together, matched rounds,
  shared points, last played time, the normalized words they both revealed, and the local
  records that include both. Each being in the card opens its being card. The card is local
  history, never a global truth.
- A room is a large circle, and only populated rooms are drawn. Room states are distinct:
  - **waiting**: no game yet, fewer than 2 confirmed players;
  - **active**: a game is in progress or 2+ players are present;
  - **full**: confirmed roster equals `maxPlayers`.
- A room with no confirmed members is dead and is removed from the map, cached announcement
  or not. A room that has had a game also dies when its confirmed roster later drops below 2.
  Dead rooms never return to the canvas.
- The confirmed members of a live room are held inside its circle. They cannot cross the rim
  and remain inside until they leave the room or the room dies. A room's radius stays in a
  readable range based on its capacity and current members.
- Beings outside a room are repelled by its rim and never pass through it. A being strongly
  attracted to a member presses against the outside.
- A room moves under the net attraction that its members receive from outside beings. The
  room also repels outsiders and other rooms. The layout never lets bodies overlap and keeps
  at least a 5-world-unit gap (5 CSS pixels at the default zoom).
- A concluded game stays on the canvas after its room dies: every participant remains as a
  record-backed being and every recorded match remains a link. The room ring itself does
  not return.
- Selecting a room opens its panel. An open room offers **join**. A full room explains that
  it is full. A record-backed dead room opens its records from the semantic room list.
- The map supports keyboard selection through a semantic room list; room player lists and
  record score rows open the same being cards. A being card lists that being's local
  connections, so a link can be reached and read without the canvas. The canvas is not the
  only way to reach a room, a being, or a connection.
- The map is absent from `/internet/`; the base landing page is unchanged.
- The map survives room, presence, and record updates without reloading the page.
- On wide screens the map remains visible while a room is open: a side pane beside the
  scrolling room. On narrow screens the room takes the whole viewport and the map returns
  when the room is left. A phone recenters the returning map on the player's being; a wide
  screen keeps its camera through entering and leaving a room.
- Ambient drift is extremely slow. Reduced-motion preferences stop drift and blinking,
  settle the layout, and draw a static map.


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

- Accepted `maxPlayers` is 2–16; new rooms use an odd limit from 5 to 15.
  `pointsTarget` is 1–1,000.
- A round roster is at most `maxPlayers`.
- At most 512 room announcements and 512 roster claims are retained per client, evicting the
  oldest inactive entries first.
- Each client retains at most 128 MiB and 65,536 game records, evicting the oldest
  `endedAt` first.
- Each client retains at most 128 MiB and 65,536 rows of completed-round receipts, evicting
  the oldest `endedAt` first.
- The seed's opaque MMMM relay cache retains at most 128 MiB and 65,536 envelopes, evicting
  the oldest first. It never parses game bodies.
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
  round timeout and its forced room exit, a record verification failure, a clock-skew
  warning, an unavailable seed event list, microphone permission denial, a missing
  microphone, blocked audio playback, and an audio connection failure each produce a
  visible, plain-language notice.
- A timeout notice remains readable after the client returns to the world map. It explains
  that the game ended because fewer than 2 players submitted a word, and it is announced as
  a game end rather than as an error.
- A local cancellation or an explicit leave does not produce an error.
- Invalid inbound traffic never produces user-facing error spam.
- Notices use the base's bottom-centre status surface and never block the game.
- Phase changes and results are announced to assistive technology.

## FR-16 — Accessibility and privacy

- The current round, clock, sealed count, scoreboard, and round history are text, not colour
  alone.
- The round history is a labelled list of this game's rounds, current first and completed
  rounds newest first. Older rounds stay behind a labelled expand control, and an update
  does not move focus or reset the player's scroll position.
- Countdowns are not announced every second.
- Focus moves only when the player acts or when a dialog opens and closes.
- Reduced-motion preferences stop world-map drift and blinking, and remove non-essential
  animation.
- The game fits a 320 px-wide viewport without horizontal page scrolling.
- Words become public when revealed. Seals are commitments, not encryption; a one-word
  space can be guessed from a commitment by a determined client.
- Nicknames, verification state, and local labels are never sent as game data.
- Event registration is local. PostHog collects product analytics and TikTok Pixel records
  page views for both products; event registration records stay local.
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
  stays in the room. It removes them from the live roster and current round, drops their
  seal or reveal, and recomputes. Play continues when at least 2 confirmed players remain.
  If fewer remain, the normal abandoned/dead-room rules apply and the room stays visible as
  a dead record. A ban never forces the banner back to the world map.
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

## FR-19 — Automatic entry and room splitting

### Automatic entry

- A client with no active room waits for the initial discovery window, then automatically
  joins the open room with the fewest live claimants.
- An open room is eligible only when it is not dead, its announcement is fresh, and at least
  one participant has a live, mutually confirming roster claim. A zero-player or
  cache-replayed room is not eligible.
- Ties are broken by the lower canonical room ID.
- If no eligible room exists, the client creates and joins a room with `maxPlayers` 5,
  `pointsTarget` 15, and `audio: false`.
- Automatic entry is attempted at most once per landing load. A successful manual join or
  create also consumes the attempt. An explicit leave returns to the world map and does not
  immediately re-enter a room.
- A round-timeout exit counts as an explicit leave for automatic entry: the client returns
  to the world map and does not re-enter a room.
- On a wide screen the world map stays on screen beside the active room panel; on a narrow
  screen the room takes the whole viewport. Creating a room or selecting another room from
  the map leaves the current room through the same teardown as an explicit leave, then
  enters the chosen room.
- Manual **join** and **create a room** actions remain available.
- Dead rooms are never selected automatically and are always refused by an explicit join.

### Lone-room moves

- A room with exactly one confirmed player is lone. After the room has been lone for 8
  seconds, with no game, no dead state, and no room dialog open, the client looks for another
  open room with at least one fresh live claimant.
- A target roster is fresh when every participant's latest claim arrived within 4 seconds.
  Stale, full, and dead rooms are not targets.
- The client prefers a room with 2+ confirmed players, choosing the fewest players and then
  the lower canonical room ID. A room with 2+ players has no lone occupant to move back.
- If no such room exists, the lowest-ID lone room is the anchor. The client moves only when
  its own room ID is higher than the anchor; the anchor stays. Every move between lone rooms
  therefore goes to a lower room ID, and two lone clients cannot swap rooms even when their
  roster views arrive at different times.
- A move uses the ordinary leave-and-join path. If the target disappears or fills before the
  join completes, the client stays in its current room, shows no join error, and retries
  after 5 seconds. A successful move shows a short notice.
- A move does not create a room, does not re-arm automatic entry, and does not count as an
  explicit leave.

### Splitting a full room

- A room is splittable when its confirmed roster equals `maxPlayers`, `maxPlayers` is odd
  and at least 5, and a child capacity of `maxPlayers + 2` stays within the 16-player
  protocol ceiling.
- When a game ends normally in a splittable room, the final board holds for its normal
  10-second pause. Then the room splits.
- The confirmed roster is ordered by canonical being ID. The first room receives the lower
  `floor(n / 2)` players and the second receives the remaining `ceil(n / 2)` players, so 5
  becomes 2 + 3 and 7 becomes 3 + 4. One room always gets exactly one more player.
- Each child room gains two capacity slots: `maxPlayers + 2`. It keeps the parent's `audio`
  flag and dictionary, and doubles its points target, capped at the 1,000-point protocol
  maximum. The default ladder is 5 players at 15 points, then 7 at 30, 9 at 60, 11 at 120,
  13 at 240, and 15 at 480.
- Child room IDs are derived deterministically from the parent room ID and the child index,
  so every peer computes the same two rooms without a coordinator or a new envelope kind.
- Each player publishes the room announcement for its assigned child and joins it as an
  ordinary room. The child rooms start their own games by the normal automatic rules.
- The parent room becomes dead. It is read-only, cannot be joined or revived, and keeps its
  records.
- If the room is no longer full when the final pause ends, it does not split and follows the
  normal rematch or death rule instead.
- A full room whose child capacity would exceed 16 does not split and follows the normal
  rematch rule instead.

---

# Visual User Stories

## VS-1 — The world map

The MMMM landing page is a warm paper canvas under an endless, very slowly drifting world.
Beings are small green-blue circles: filled and gently blinking when online, hollow when
known only from records. Gray links between them grow wider and pull harder as their shared
match points accumulate. Rooms are large ink rings; their confirmed players stay inside,
pressing against the rim when outside friends pull on them. A room drifts toward the net
pull of its occupants, while outsiders and other rooms keep their distance. Waiting rooms
have a quiet ring; active rooms carry a small accent dot and their round; full rooms are
darker. A room with no beings left is dead and leaves the canvas. The games it hosted stay
as record-backed beings and the links between them. The selected room gets a stronger
accent ring. **Drag to pan**, use the wheel or a pinch to zoom, and the recenter control brings the
camera back to you. A phone that returns from a room or another app finds you at the
center again. Hovering or selecting a being shows its name; selecting one opens its
full card. The room list and room player lists expose the same rooms and beings to a
keyboard and screen reader.

## VS-2 — Automatic entry and the create-room dialog

After discovery the client joins the open room with the fewest participants. If none is
available, it creates a five-player room automatically and opens it. On a wide screen the
world map stays in view while the room is open and becomes the full destination again after
an explicit leave; on a narrow screen the room replaces the map until it is left. The event
panel is a manual destination. If the room stays lone for 8 seconds, the client
moves to a room with other players, or to the lowest-ID lone room, and a quiet notice says
that it moved because it was alone.

The persistent **create a room** action opens a quiet modal: **start a room**. It asks for
**players** (default 5, odd values 5–15) and **points to win** (default 15, 1–1,000).
Changing the capacity updates the suggested target along the doubling ladder (7 → 30,
9 → 60) until the creator types a custom value. The dialog also has an unchecked **offer a
live audio channel** toggle. A short line explains that the creator
is not a host, that a full room splits after its game, that configuration cannot change
including the word list, and that audio never starts automatically. **create room**
publishes the room and opens it. **not now** dismisses the dialog. The dialog does not trap
focus, and Escape dismisses it.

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
capacity, points target, audio availability, and current players. On a wide screen the panel
sits beside the world map, which stays visible and pannable; on a narrow screen the panel
takes the whole viewport until the room is left. The room list inside the panel is the
keyboard path to other rooms. **leave room** closes the panel and leaves me on the open map,
with no automatic re-entry. An open room offers
**join**. A full room says **full** and offers no join action. A dead room shows **dead** and
opens its records. The newest game's rounds, final scores, and witnesses appear in the same
record card; earlier games are listed below it. An audio room explains that audio stays off
until the player enables it
after joining. A waiting room explains that a game starts automatically at 2+ players; when
a confirmed room-mate is already in a game it says so and that the joiner enters the next
round. Current game rounds and witness-signed records are linked from the panel. The player
list is headed **beings**, with a one-line explanation that one being is one browser identity. A
large target card reads **15 points to win** above the scores, and every being's total is
shown against it as **7 / 15**. A square score box in the room header shows the local
being's own total as **your points · 7 · of 15 to win**, so a player can read their score
without scanning the being list. Each player row shows `direct` when this client has an open
direct WebRTC data channel to that player, otherwise `relay` when the player is reachable
through relayed roster claims. A direct row may add the coarse `v4`, `v6`, or `hidden` path
family. The local player's row has no connection-path label.

## VS-5 — The round

The room view shows **round 4 · 38s** above a large empty word field labelled **your word**.
The round header names the phase in a small layered stack: the current phase reads **thinking
phase**, **reveal phase**, **result phase**, or **final phase**; the finished phase peeks
above at 30% opacity and one-fifth height, and the coming phase sits below at 50% opacity at
two-fifths height, prefixed **next:**. Both neighbours are flattened with a vertical scale
and carry a 5px left margin. The sealed count reads **3 of 4
beings**. After sealing, the field becomes **sealed · waiting for the room**. When the round
ends, every revealed word appears at once with its player's short identifier and local
nickname. The five-second reveal shows one card per player and does not repeat the words in a
grouped result below. Each player's round points are shown as **matches × characters** in the
round history. Missing reveals read **lost in thought**. The clock is text, never a
colour-only bar.

If the clock expires with fewer than 2 seals, the room holds the round open and reads
**waiting for a second seal**. A second seal closes the round immediately. A quiet
five-minute line shows how long the room has left before the game ends; if no second seal
arrives, the game ends and the room closes.

The revealed board stays for 5 seconds. A quiet line reads **next round in 4s**. When it
reaches zero the next round begins with a fresh **your word** field. The finished round
moves down beneath it into a scrollable history. The history is present from the first
round: the current round sits at the top with its phase and sealed count, and each finished
round keeps its round number, its words with their players, and its points. A thin rule
separates one round from the next. It never disappears during a result phase; the latest
finished round is visible immediately. The history starts fresh with each new game, stays
visible through the final board, and is also available in the saved record. On a phone the
history scrolls below the field without pushing the clock or word field away.

## VS-6 — The final board

When a player reaches the target, the room shows **game over**, the winner or **draw**, and
every player's total. The board also shows each player's match count and best word. A
10-second line counts down to the next game. In a full room the line says **split in 10s**,
and the room divides into two child rooms with two more capacity slots and double the points
target when it reaches zero.
If fewer than 2 players remain, the room reads **dead** and offers its records. A timeout
skips the final board: the room closes immediately and the world map shows the timeout
notice.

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
word arrived.**, **Your seal did not reveal. The round scored you zero.**, **Not enough
beings answered. The room closed.**, **This record did not verify.**, and **The seed event
list is unavailable.** Each explains the cause and the next step. They never cover the word
field or block the next round. The timeout notice stays on the world map and says that no
one was placed in another room.

## VS-9 — Phone and reduced motion

On a phone the world map fills the upper screen on the landing. When a room opens, the room
takes the whole screen and the map is hidden; the room panel scrolls on its own, with the
word field, waiting room, and player list stacked vertically. Leaving the room restores the
map, recentered on you, with its layout intact. A short landscape viewport also shows only
the room, keeping its height. The room list and event panel become bottom sheets, and the
round view stacks vertically. The word field stays reachable above the keyboard. Dead rooms
and full rooms remain distinguishable by shape, label, and opacity. Reduced-motion
preferences place the map at rest and remove drift and blinking.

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
confirmation as the base. Confirming removes the player from the live roster and current
round immediately, but keeps you in the room. If at least two confirmed players remain, play
continues and the next round excludes the banned player. If fewer remain, the room ends as
abandoned and stays visible as a dead record; you are not returned to the world map. The
room stays on the world map for everyone else. A banned player who tries to join later is
never shown in this client's roster, and the room may split rather than include them.

## VS-12 — The world map while in a room

On a wide screen the world map never disappears when a room opens. It is the left pane, and
the room is a warm paper panel that scrolls on its own to the right; the map keeps drifting
and stays one click from every other room. On a phone the map gives the screen to the room
while it is open: the room header, word field, timer, scores, and records own the scroll, and
no map dock takes space above them. Leaving the room restores the full-map landing, centered
on you. The same map instance carries its layout through the whole visit; a wide screen keeps
its camera, so only the phone returns to the self.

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

New rooms use an odd `maxPlayers` from 5 to 15. The parser accepts 2–16 so rooms created
before the split rule remain readable and playable. `audio` is an immutable room
capability, not a live state. `false` means text-only; `true` means the room offers an
audio channel that every player must still enable explicitly.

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
- `/mmmm/` serves the playable game: world-map landing, create/join room flow, optional
  opt-in room audio, automatic games, sealed rounds, scoring, records, round receipts,
  witness signatures, seed events, and dead rooms.
- `docs/mmmm/IMPLEMENTATION_DECISIONS.md` records the implemented constants and protocol
  decisions.

# Open Questions

None. The game spec is ready for implementation.
