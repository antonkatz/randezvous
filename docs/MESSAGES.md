# Message types and payloads

This is a wire-format reference for the current build. It covers the base
(`internet`) and the game (`MMMM`). Canonical product behavior lives in
[`internet/SPEC.md`](internet/SPEC.md) and [`mmmm/SPEC.md`](mmmm/SPEC.md); this page
describes the shapes that the code actually sends and accepts.

Conventions used below:

- All timestamps are Unix milliseconds.
- `<id>` means a canonical 88-bit identifier: exactly 15 URL-safe base64url characters.
  Being IDs, rendezvous IDs, channel IDs, room IDs, and game IDs all use this form.
- `""` as a `channelId` means "not channel-scoped": mesh signalling, or a direct media
  request that started outside a channel.
- Long keys, signatures, and digests are abbreviated in later examples. Values are
  illustrative; a copied example will not verify without a matching private key.

## Index

| Message | Layer | Transport | Purpose |
| --- | --- | --- | --- |
| `GOING` | Signed application envelope | WebRTC data channel | Announce attendance at a rendezvous time |
| `PING` | Signed application envelope | WebRTC data channel | Announce presence |
| `SIGNAL` | Signed application envelope | WebRTC data channel | WebRTC offers, answers, ICE, and media session consent |
| `MMMM` | Signed application envelope | WebRTC data channel | Opaque game traffic |
| `bootstrap-offer` / `bootstrap-answer` / `bootstrap-ice` | Unsigned bootstrap frame | Seed WebSocket | First SDP/ICE exchange with the seed |
| `mesh-challenge` / `mesh-hello` / `mesh-welcome` / `mesh-seed` | Unsigned mesh control | WebRTC data channel | Authenticate a seed data channel |
| `mesh-peers` / `mesh-peers-request` | Unsigned mesh control | WebRTC data channel | Seed peer introductions |
| `mesh-stats` / `mesh-stats-request` | Unsigned mesh control | WebRTC data channel | Seed relay counters |
| `mesh-events` / `mesh-events-request` | Unsigned mesh control | WebRTC data channel | Seed event snapshot |
| `meta` / binary chunk / `window` / `ack` | Image channel frame | Dedicated WebRTC data channel | Image transfer mechanics |

The only signed application envelope types are `PING`, `GOING`, `SIGNAL`, and `MMMM`.
Everything else is unsigned transport or connection mechanics and must never be treated
as an application message. Relayed `PING`, `GOING`, and `MMMM` envelopes carry an optional
`receipts` array; `SIGNAL` never does.

## Signed envelopes

Every application message uses the same envelope:

```json
{
  "v": 1,
  "type": "GOING",
  "author": "ptl3ifyP2bzkFmU",
  "publicKey": "7j46rfo_2_XYDmo9DWG47rNiGPIbXR42L4A8pYGzysU19pHX3cvV5FoQ2kQ5UqKDr1ocIYBVy0Lnnxr2AZaaCOY",
  "createdAt": 1796500200000,
  "payload": {
    "type": "GOING",
    "rendezvousId": "1O8DVSJCmM_TUEo",
    "scheduledAt": 1796500800000
  },
  "signature": "bHUTzVAkYaeXNu6Ksm5oeTGdBvVKEW5yRTqo3H7AiZKVZPqb1KEqB8j5yN_OualscV3IFDEyQJFltRUHLpW3mA"
}
```

| Field | Type | Constraints |
| --- | --- | --- |
| `v` | number | Exactly `1`. |
| `type` | string | One of `PING`, `GOING`, `SIGNAL`, `MMMM`. Must equal `payload.type`. |
| `author` | string | Canonical `<id>`, derived from `publicKey`. |
| `publicKey` | string | Raw uncompressed P-256 key: 65 bytes, 87 base64url characters, first byte `0x04`. |
| `createdAt` | number | Positive safe integer. Must not be more than 60 seconds in the receiver's future. |
| `payload` | object | Type-specific shape below. Unknown keys are rejected. |
| `signature` | string | Raw ECDSA P-256 / SHA-256 signature, 64 bytes, 86 base64url characters. |

Every application payload repeats the envelope family as its own `type`, and the two values
must match. MMMM game bodies keep a separate `kind` discriminator (`room`, `roster`, `seal`,
and so on).

### Signing and verification

1. The body is `{v, type, author, publicKey, createdAt, payload}`.
2. The signed bytes are canonical JSON: object keys sorted recursively, `undefined`
   values omitted, every own enumerable key included (including `__proto__`).
3. The signature is ECDSA P-256 / SHA-256 over the UTF-8 canonical JSON, encoded raw as
   `r || s`.
4. The being ID is the first 11 bytes of `SHA-256(raw publicKey)`, base64url encoded.
   A receiver rejects an envelope whose `author` does not match its key.
5. The envelope has exactly the seven keys above, plus an optional `receipts` array on a
   relayed `PING`, `GOING`, or `MMMM`. `SIGNAL` never carries receipts. Extra keys are
   rejected at the envelope, payload, and `data` levels.
6. The envelope ID is the SHA-256 of the canonical JSON of the signed envelope with any
   `receipts` field omitted, base64url encoded. Relays use it for flood-once deduplication;
   receipt chains do not change message identity.

A signed message larger than 200,000 bytes is dropped. Application envelopes travel only
over WebRTC data channels; the seed WebSocket refuses `PING`, `GOING`, and `SIGNAL` and
closes the connection if it sees one.

### Lifetime and replay

| Type | Valid until | Replayed from cache? |
| --- | --- | --- |
| `PING` | `createdAt + 5 minutes` | Yes |
| `GOING` | `scheduledAt + 3 minutes` | Yes |
| `SIGNAL` | `createdAt + 2 minutes` | No |
| `MMMM` | `createdAt + 15 minutes` in the base relay | Yes, as opaque traffic |

`PING`, `GOING`, and `MMMM` are cached and replayed to newly connected peers. `SIGNAL` is
forwarded flood-once while live and deduplicated for its short TTL, but it is not replayed
as history. A relay appends its signed receipt when it forwards or replays a `PING`,
`GOING`, or `MMMM`; the cache stores the original envelope without receipts.

## Relay receipts

There is no separate path envelope. Every relay that forwards a `PING`, `GOING`, or
`MMMM` appends a signed receipt to the original envelope. The original author signature is
never replaced, and the envelope ID does not change because it excludes `receipts`.

```json
"receipts": [
  {
    "relay": "R1bE7cKp2mQxT9n",
    "publicKey": "BHUTzVAkYaeXNu6Ksm5oeTGdBvVKEW5yRTqo3H7AiZKVZPqb1KEqB8j5yN_OualscV3IFDEyQJFltRUHLpW3mA",
    "previous": "",
    "signature": "bHUTzVAkYaeXNu6Ksm5oeTGdBvVKEW5yRTqo3H7AiZKVZPqb1KEqB8j5yN_OualscV3IFDEyQJFltRUHLpW3mA"
  }
]
```

| Receipt field | Type | Constraints |
| --- | --- | --- |
| `relay` | string | Canonical `<id>` derived from `publicKey`. |
| `publicKey` | string | Raw uncompressed P-256 key. |
| `previous` | string | `""` for the first hop, otherwise a 32-byte base64url SHA-256 digest. |
| `signature` | string | Raw ECDSA P-256 / SHA-256 signature. |

A receipt signs canonical JSON:

```json
{
  "v": 1,
  "purpose": "rdz-relay-receipt",
  "envelopeId": "<SHA-256 of the envelope without receipts>",
  "author": "ptl3ifyP2bzkFmU",
  "relay": "R1bE7cKp2mQxT9n",
  "previous": ""
}
```

A relay verifies every existing receipt, rejects duplicate relays or a broken previous-hash
chain, refuses to append beyond eight receipts, and appends its own receipt before forwarding.
The cache stores the original envelope; replay appends the replaying relay's receipt. The
seed is an ordinary relay and signs its forwarded envelopes.

Receiving a receipted envelope gives the recipient an **inbound** observation: the ordered
relays that carried that message from its author to this browser. A client keeps a bounded,
session-only set of observed paths per author and shows them shortest first. Receipts are
diagnostic evidence, not routing state, delivery proof, trust, or part of a game record.

## GOING

Announces that a being intends to attend a rendezvous at a particular time. Setting a
rendezvous always sends `GOING`; a guest may also send one to put itself on the board.
Anyone may announce for any rendezvous ID.

### Payload

```json
{
  "type": "GOING",
  "rendezvousId": "1O8DVSJCmM_TUEo",
  "scheduledAt": 1796500800000
}
```

| Field | Type | Constraints |
| --- | --- | --- |
| `type` | string | Exactly `GOING`. |
| `rendezvousId` | string | Canonical `<id>` of the rendezvous/channel. |
| `scheduledAt` | number | Positive safe integer. At most `createdAt + 7 days`. |

Rules:

- The announcement is valid until `scheduledAt + 3 minutes`. Late arrivals after that are
  ignored.
- The seven-day horizon is measured from the envelope's signed `createdAt`, not from the
  receiver's clock, so ordinary clock skew does not change it.
- The scheduled time is coordination only. It does not gate WebRTC connections, images, or
  audio.
- **Join now** signs a `GOING` for the current minute with seconds normalized to zero.
- Clients show every valid claim for a channel and do not elect a canonical time. Display
  grouping deduplicates by being + channel + local `HH:mm` and keeps the newest signed
  claim if duplicates conflict.
- An existing `GOING` is not retracted when the active mask changes. It expires on its own.

## PING

Announces that a being is online. A peer sends one every 3 minutes by default, and a page
that becomes visible again sends one promptly. Receiving a valid `PING` keeps the being
online for 5 minutes from its signed `createdAt`.

### Payload

Ordinary being:

```json
{
  "type": "PING"
}
```

Untrustable infrastructure peer (the seed):

```json
{
  "type": "PING",
  "untrustable": true
}
```

| Field | Type | Constraints |
| --- | --- | --- |
| `type` | string | Exactly `PING`. |
| `untrustable` | boolean | Optional. If present, must be exactly `true`; `false` is invalid and must be omitted. |

Rules:

- `untrustable` is a signed self-declaration that the peer is not a social being. Clients
  must not offer verification or pinning for it, and clear any existing verification or
  pin. It changes nothing about signature verification, presence, or relay.
- A `PING` is valid when `now - createdAt <= 5 minutes` and it is not more than 60 seconds
  in the future.
- Flood-once relay and replay apply. A being disappears from the online list when no fresh
  `PING` has arrived for 5 minutes.
- The seed publishes its own `PING` with `untrustable: true`.

## SIGNAL

Carries WebRTC connection mechanics and media-session consent. `SIGNAL` is not a
user-visible message: it creates mesh links, image sessions, and voice sessions. It is
always addressed to one target being and signed by its creator.

### Payload shape

```json
{
  "type": "SIGNAL",
  "target": "9tI7mkUV94X7Yqs",
  "channelId": "1O8DVSJCmM_TUEo",
  "signal": "image-offer",
  "transferId": "GuN6eBF46TgKkkW3",
  "data": {
    "sizeMb": 1.8
  }
}
```

| Field | Type | Constraints |
| --- | --- | --- |
| `type` | string | Exactly `SIGNAL`. |
| `target` | string | Canonical `<id>` of the recipient. |
| `channelId` | string | Canonical `<id>`, or `""` for mesh mechanics and direct transfers. |
| `signal` | string | One of the signal kinds below. |
| `transferId` | string | 1–64 characters, `[A-Za-z0-9_-]` only. |
| `data` | object | Signal-specific. Must be absent when the signal carries no data. |

### Signal kinds

| `signal` | `channelId` | `data` | Meaning |
| --- | --- | --- | --- |
| `mesh-offer` | `""` | `{"sdp":{"type":"offer","sdp":"..."}}` | Open a direct mesh data channel. |
| `mesh-answer` | `""` | `{"sdp":{"type":"answer","sdp":"..."}}` | Answer a mesh offer. |
| `mesh-ice` | `""` | `{"candidate":{...}}` | ICE candidate for a mesh link. |
| `offer` | channel or `""` | `{"sdp":{"type":"offer","sdp":"..."}}` | Open the media connection for an accepted image/voice transfer. |
| `answer` | channel or `""` | `{"sdp":{"type":"answer","sdp":"..."}}` | Answer a media offer. |
| `ice` | channel or `""` | `{"candidate":{...}}` | ICE candidate for a media connection. |
| `image-offer` | channel or `""` | `{"sizeMb":n}` or `{"sizeMb":n,"direct":true}` | Request consent to send one image. |
| `image-accept` | same as offer | none | Recipient accepts the image. |
| `image-decline` | same as offer | none, or `{"reason":"..."}` | Recipient declines or sender cancels. |
| `audio-request` | channel or `""` | none, or `{"direct":true}` | Request a voice session. |
| `audio-accepting` | same as request | none | Recipient chose accept and is granting microphone permission. |
| `audio-accept` | same as request | none | Recipient's microphone stream is ready. |
| `audio-decline` | same as request | none | Recipient declines or sender cancels. |
| `audio-end` | same as request | none | End a live voice session. |
| `audio-mute` | same as request | `{"muted":true}` or `{"muted":false}` | Change local microphone mute state. |

Data constraints:

- `sdp` is `{type, sdp}`. The type must match the signal (`offer` for offers, `answer` for
  answers). The SDP string is non-empty and at most 64 KiB.
- `candidate` is `{candidate, sdpMid?, sdpMLineIndex?, usernameFragment?}`. Candidate text
  is at most 4 KiB; mid and username fields are at most 256 characters; the line index is
  an integer from 0 to 65,535. `null` is accepted for the optional fields.
- `image-offer.sizeMb` is greater than 0 and at most 25. `direct: true` is required exactly
  when `channelId` is `""`; a channel offer must omit it.
- `image-decline.reason`, when present, is 1–200 characters.
- `audio-request` omits `data` in a channel. A direct request uses `""` and
  `{"direct":true}`.
- The remaining signals carry no `data` at all.

Authorization:

- Every `SIGNAL` is addressed to `target` and is only accepted by that being.
- Channel and media signals are accepted only from a locally verified being.
- A channel request requires the recipient to be viewing that channel or to have an active
  `GOING` in it. A direct request uses `channelId: ""` and `direct: true` and bypasses the
  channel check.
- Follow-up `offer`, `answer`, `ice`, `image-*`, and `audio-*` signals are bound to the
  transfer ID and counterparty opened by the first request.
- `verifiedOnlySignalling` additionally restricts direct mesh links and `SIGNAL` traffic to
  verified beings. The seed is exempt as bootstrap infrastructure.

### Examples

Mesh offer:

```json
{
  "type": "SIGNAL",
  "target": "9tI7mkUV94X7Yqs",
  "channelId": "",
  "signal": "mesh-offer",
  "transferId": "GuN6eBF46TgKkkW3",
  "data": {
    "sdp": {
      "type": "offer",
      "sdp": "v=0\r\no=- 4611731400430051336 2 IN IP4 127.0.0.1\r\n..."
    }
  }
}
```

Direct image request:

```json
{
  "type": "SIGNAL",
  "target": "9tI7mkUV94X7Yqs",
  "channelId": "",
  "signal": "image-offer",
  "transferId": "GuN6eBF46TgKkkW3",
  "data": {
    "sizeMb": 1.8,
    "direct": true
  }
}
```

Channel voice request:

```json
{
  "type": "SIGNAL",
  "target": "9tI7mkUV94X7Yqs",
  "channelId": "1O8DVSJCmM_TUEo",
  "signal": "audio-request",
  "transferId": "GuN6eBF46TgKkkW3"
}
```

Mute change:

```json
{
  "type": "SIGNAL",
  "target": "9tI7mkUV94X7Yqs",
  "channelId": "1O8DVSJCmM_TUEo",
  "signal": "audio-mute",
  "transferId": "GuN6eBF46TgKkkW3",
  "data": {
    "muted": true
  }
}
```

## MMMM

MMMM game traffic is a signed envelope with `type: "MMMM"`. The base verifies and relays
it as opaque traffic; the game strictly parses `payload.game` before use.

```json
{
  "type": "MMMM",
  "game": {
    "kind": "room",
    "roomId": "1O8DVSJCmM_TUEo",
    "maxPlayers": 5,
    "pointsTarget": 25,
    "audio": false
  }
}
```

Outer payload constraints:

- Exactly `type` and `game`.
- `game` is a record whose `kind` is a non-empty string of at most 64 characters.
- The game parser then accepts exactly one of the game payload kinds below, rejecting
  unknown keys and invalid bounds.

The base uses one 15-minute relay TTL for every `MMMM` envelope
(`createdAt + 15 minutes`). Game-specific staleness rules are applied on top of that.
`MMMM` traffic counts toward relay totals but never appears in the base traffic event log.

### Room and roster

#### `room`

Announces a discoverable room.

```json
{
  "kind": "room",
  "roomId": "1O8DVSJCmM_TUEo",
  "maxPlayers": 5,
  "pointsTarget": 25,
  "audio": false
}
```

| Field | Type | Constraints |
| --- | --- | --- |
| `roomId` | string | Canonical `<id>`. |
| `maxPlayers` | number | Integer 2–16 accepted. New rooms use an odd value from 5–15; default 5. |
| `pointsTarget` | number | Integer 1–1,000. Default 25. |
| `audio` | boolean | Whether the room offers optional live audio. |

Configuration is immutable for a room ID. Any player may re-announce the same
configuration with a fresh timestamp; a conflicting configuration is ignored. A room
announcement is valid for 15 minutes and is refreshed about every 3 minutes while players
are present.

#### `roster`

A player's claim about who is active in a room.

```json
{
  "kind": "roster",
  "roomId": "1O8DVSJCmM_TUEo",
  "gameId": "rLBBOKYDU6AcAJ4",
  "round": 1,
  "players": [
    "ptl3ifyP2bzkFmU",
    "9tI7mkUV94X7Yqs",
    "XEHUVeuUhxrq9Ls"
  ],
  "observedAt": 1796500120000
}
```

| Field | Type | Constraints |
| --- | --- | --- |
| `roomId` | string | Canonical `<id>`. |
| `gameId` | string or `null` | Canonical `<id>` when a game is active. |
| `round` | number or `null` | Non-negative safe integer when a game is active. |
| `players` | string[] | Unique canonical being IDs, at most 16. The author includes itself. |
| `observedAt` | number | Positive safe integer timestamp. |

Roster claims are published while a player is in the room, at most once every 2 seconds.
They are applied at round boundaries. A player is confirmed only when the candidate players
mutually list each other and are connected.

### Game lifecycle

#### `game-start`

```json
{
  "kind": "game-start",
  "roomId": "1O8DVSJCmM_TUEo",
  "gameId": "rLBBOKYDU6AcAJ4",
  "players": [
    "ptl3ifyP2bzkFmU",
    "9tI7mkUV94X7Yqs"
  ],
  "startedAt": 1796500125000
}
```

`gameId` is a fresh 88-bit identifier. `players` is the starting roster. The starter is the
confirmed player with the lowest canonical being ID. Peers accept the first valid
`game-start` for a room and game.

#### `round-start`

```json
{
  "kind": "round-start",
  "roomId": "1O8DVSJCmM_TUEo",
  "gameId": "rLBBOKYDU6AcAJ4",
  "round": 1,
  "players": [
    "ptl3ifyP2bzkFmU",
    "9tI7mkUV94X7Yqs"
  ]
}
```

`round` is a non-negative safe integer; live games start at round 1. The envelope's signed
`createdAt` is the round start time. Peers accept the first valid `round-start` for a round.

#### `seal`

Commits to a word without revealing it.

```json
{
  "kind": "seal",
  "roomId": "1O8DVSJCmM_TUEo",
  "gameId": "rLBBOKYDU6AcAJ4",
  "round": 1,
  "commitment": "wUgmuP2qA7ZFnhxNB-Gg0NME94DW15Q1SsxpCu9j85s"
}
```

`commitment` is a 32-byte SHA-256 digest (43 base64url characters) of:

```text
canonicalJson({kind: "mmmm-seal", roomId, gameId, round, word, nonce})
```

A player may have at most one valid seal per round. Each distinct player's seal extends the
think clock by 10 seconds, up to a 60-second maximum from the round start.

#### `reveal`

```json
{
  "kind": "reveal",
  "roomId": "1O8DVSJCmM_TUEo",
  "gameId": "rLBBOKYDU6AcAJ4",
  "round": 1,
  "word": "moon",
  "nonce": "KFB3UfHGpzKcZAuiVq3NkQ"
}
```

`word` is normalized (NFKC, trimmed, lowercase, no whitespace, 1–32 code points, letters,
marks, numbers, apostrophe, and hyphen only). `nonce` is exactly 16 bytes, 22 base64url
characters. A reveal is accepted only when it matches a canonical seal for the same room,
game, and round.

#### `game-end`

```json
{
  "kind": "game-end",
  "roomId": "1O8DVSJCmM_TUEo",
  "gameId": "rLBBOKYDU6AcAJ4",
  "reason": "target",
  "scores": [
    { "beingId": "ptl3ifyP2bzkFmU", "total": 26 },
    { "beingId": "9tI7mkUV94X7Yqs", "total": 14 }
  ],
  "winner": "ptl3ifyP2bzkFmU"
}
```

| Field | Type | Constraints |
| --- | --- | --- |
| `reason` | string | Exactly `target` or `abandoned`. |
| `scores` | array | Unique canonical being IDs with non-negative integer totals; at most 16. |
| `winner` | string or `null` | Canonical being ID, or `null` for a draw. |

A game ends at the target score, or as `abandoned` when the confirmed roster drops below
two players. `abandoned` games declare no winner.

### Record sharing

Record messages are targeted by a `target` being ID inside the game payload. They are
still carried in ordinary signed `MMMM` envelopes and relayed flood-once by the base; the
game ignores traffic whose `target` is not the local being.

#### `record-offer`

```json
{
  "kind": "record-offer",
  "roomId": "1O8DVSJCmM_TUEo",
  "gameId": "rLBBOKYDU6AcAJ4",
  "digest": "wUgmuP2qA7ZFnhxNB-Gg0NME94DW15Q1SsxpCu9j85s",
  "summary": {
    "startedAt": 1796500125000,
    "endedAt": 1796500600000,
    "players": [
      "ptl3ifyP2bzkFmU",
      "9tI7mkUV94X7Yqs"
    ],
    "scores": [
      { "beingId": "ptl3ifyP2bzkFmU", "total": 26 },
      { "beingId": "9tI7mkUV94X7Yqs", "total": 14 }
    ],
    "winner": "ptl3ifyP2bzkFmU"
  },
  "signatures": [
    {
      "author": "9tI7mkUV94X7Yqs",
      "signature": "bHUTzVAkYaeXNu6Ksm5oeTGdBvVKEW5yRTqo3H7AiZKVZPqb1KEqB8j5yN_OualscV3IFDEyQJFltRUHLpW3mA"
    }
  ],
  "bodySize": 48123,
  "chunkCount": 3,
  "target": "9tI7mkUV94X7Yqs"
}
```

| Field | Type | Constraints |
| --- | --- | --- |
| `digest` | string | 32-byte SHA-256, 43 base64url characters. |
| `summary.startedAt`, `summary.endedAt` | number | Positive safe integers; `endedAt >= startedAt`. |
| `summary.players` | string[] | Unique canonical being IDs, at most 16. |
| `summary.scores` | array | Unique canonical IDs with non-negative integer totals; at most 16. |
| `summary.winner` | string or `null` | Canonical being ID, or `null`. |
| `signatures` | array | At most 16 unique witness authors; each signature is 64 bytes (86 base64url characters). |
| `bodySize` | number | Integer 1–524,288 bytes. |
| `chunkCount` | number | Integer 1–64. |
| `target` | string | Canonical being ID of the intended recipient. |

#### `record-request`

```json
{
  "kind": "record-request",
  "roomId": "1O8DVSJCmM_TUEo",
  "gameId": "rLBBOKYDU6AcAJ4",
  "digest": "wUgmuP2qA7ZFnhxNB-Gg0NME94DW15Q1SsxpCu9j85s",
  "target": "ptl3ifyP2bzkFmU"
}
```

Asks the recipient to send the record body identified by `digest`.

#### `record-chunk`

```json
{
  "kind": "record-chunk",
  "roomId": "1O8DVSJCmM_TUEo",
  "gameId": "rLBBOKYDU6AcAJ4",
  "digest": "wUgmuP2qA7ZFnhxNB-Gg0NME94DW15Q1SsxpCu9j85s",
  "index": 0,
  "count": 3,
  "data": "eyJraW5kIjoibW1tbS1yZWNvcmQiLCJyb29tSWQiOi...",
  "target": "9tI7mkUV94X7Yqs"
}
```

`index` is zero-based and must be less than `count`. `count` is 1–64. `data` is at most
90,000 characters. Every chunk is signed in its own envelope; the assembled body is at most
512 KiB. All chunks for one record use the same digest.

#### `record-sign`

```json
{
  "kind": "record-sign",
  "roomId": "1O8DVSJCmM_TUEo",
  "gameId": "rLBBOKYDU6AcAJ4",
  "digest": "wUgmuP2qA7ZFnhxNB-Gg0NME94DW15Q1SsxpCu9j85s",
  "signature": "bHUTzVAkYaeXNu6Ksm5oeTGdBvVKEW5yRTqo3H7AiZKVZPqb1KEqB8j5yN_OualscV3IFDEyQJFltRUHLpW3mA",
  "target": "ptl3ifyP2bzkFmU"
}
```

A witness signature over the record digest. A record accepts at most one signature per
author.

#### `record-decline`

```json
{
  "kind": "record-decline",
  "roomId": "1O8DVSJCmM_TUEo",
  "gameId": "rLBBOKYDU6AcAJ4",
  "digest": "wUgmuP2qA7ZFnhxNB-Gg0NME94DW15Q1SsxpCu9j85s",
  "reason": "The round 2 reveal does not match its seal.",
  "target": "ptl3ifyP2bzkFmU"
}
```

`reason` is 1–200 characters.

### Room audio

#### `audio-state`

```json
{
  "kind": "audio-state",
  "roomId": "1O8DVSJCmM_TUEo",
  "enabled": true,
  "muted": false
}
```

Published when audio state changes and at least every 5 seconds while enabled. A state older
than 15 seconds is stale. Audio exists only in rooms announced with `"audio": true`, and a
player outside the confirmed roster is ignored.

#### `audio-signal`

An SDP offer or answer:

```json
{
  "kind": "audio-signal",
  "roomId": "1O8DVSJCmM_TUEo",
  "target": "9tI7mkUV94X7Yqs",
  "transferId": "GuN6eBF46TgKkkW3",
  "signal": "offer",
  "sdp": {
    "type": "offer",
    "sdp": "v=0\r\no=- 4611731400430051336 2 IN IP4 127.0.0.1\r\n..."
  }
}
```

An ICE candidate:

```json
{
  "kind": "audio-signal",
  "roomId": "1O8DVSJCmM_TUEo",
  "target": "9tI7mkUV94X7Yqs",
  "transferId": "GuN6eBF46TgKkkW3",
  "signal": "ice",
  "candidate": {
    "candidate": "candidate:842163049 1 udp 1677729535 203.0.113.7 54321 typ srflx",
    "sdpMid": "0",
    "sdpMLineIndex": 0,
    "usernameFragment": "abcd"
  }
}
```

| Field | Type | Constraints |
| --- | --- | --- |
| `roomId` | string | Canonical `<id>`. |
| `target` | string | Canonical being ID of the intended peer. |
| `transferId` | string | 1–64 URL-safe characters. |
| `signal` | string | `offer`, `answer`, or `ice`. |
| `sdp` | object | Required for `offer`/`answer`; forbidden for `ice`. Same SDP bounds as `SIGNAL`. |
| `candidate` | object | Required for `ice`; forbidden for `offer`/`answer`. Same candidate bounds as `SIGNAL`. |

The lower canonical being ID offers and the higher ID answers. Only confirmed room players
may publish audio state or audio signals. Audio media itself travels as WebRTC media
tracks, never inside a game payload.

### Implementation note

The current wire parser accepts exactly the fields shown above. The game spec's room
description also mentions a pinned `dictionary` field; this build does not send or accept
it, so it is deliberately absent from the `room` payload.

## Unsigned transport frames

These frames are not signed envelopes. They are validated structurally and are accepted
only from the expected peer.

### WebSocket bootstrap

The browser opens a WebSocket to the seed for discovery and the first SDP/ICE exchange. It
is never used for application messages.

| Frame | Direction | Shape |
| --- | --- | --- |
| `bootstrap-offer` | browser → seed | `{"type":"bootstrap-offer","sdp":{"type":"offer","sdp":"..."}}` |
| `bootstrap-answer` | seed → browser | `{"type":"bootstrap-answer","sdp":{"type":"answer","sdp":"..."}}` |
| `bootstrap-ice` | both ways | `{"type":"bootstrap-ice","candidate":{...}}` |

```json
{
  "type": "bootstrap-ice",
  "candidate": {
    "candidate": "candidate:842163049 1 udp 1677729535 203.0.113.7 54321 typ srflx",
    "sdpMid": "0",
    "sdpMLineIndex": 0,
    "usernameFragment": "abcd"
  }
}
```

Only these three frame types are accepted on the bootstrap socket. A `PING`, `GOING`, or
`SIGNAL` frame closes the connection with code `1008`. SDP and candidate validation is the
same as in `SIGNAL`.

### WebRTC mesh control

After the seed's `rdz` data channel opens, the seed authenticates the browser before
accepting application traffic.

Handshake:

1. Seed sends `mesh-challenge` with a random 16-byte nonce.
2. Browser signs the UTF-8 text `rdz-mesh-hello:<nonce>` and sends `mesh-hello`.
3. Seed verifies the signature and that the being ID derives from `publicKey`.
4. Seed sends `mesh-welcome`, its own `mesh-seed` identity, replays cached envelopes, and
   starts sending peer, stats, and event snapshots.

| Frame | Direction | Shape |
| --- | --- | --- |
| `mesh-challenge` | seed → browser | `{"type":"mesh-challenge","nonce":"<22-char base64url>"}` |
| `mesh-hello` | browser → seed | `{"type":"mesh-hello","humanId":"<id>","publicKey":"...","nonce":"...","signature":"..."}` |
| `mesh-welcome` | seed → browser | `{"type":"mesh-welcome"}` |
| `mesh-seed` | seed → browser | `{"type":"mesh-seed","humanId":"<id>","publicKey":"...","untrustable":true}` |
| `mesh-peers` | seed → browser | `{"type":"mesh-peers","peers":[{"humanId":"<id>","publicKey":"..."}]}` |
| `mesh-peers-request` | browser → seed | `{"type":"mesh-peers-request"}` |
| `mesh-stats-request` | browser → seed | `{"type":"mesh-stats-request"}` |
| `mesh-stats` | seed → browser | `{"type":"mesh-stats","stats":{...}}` |
| `mesh-events-request` | browser → seed | `{"type":"mesh-events-request"}` |
| `mesh-events` | seed → browser | `{"type":"mesh-events","generatedAt":n,"events":[...]}` |

`mesh-hello` example:

```json
{
  "type": "mesh-hello",
  "humanId": "ptl3ifyP2bzkFmU",
  "publicKey": "7j46rfo_2_XYDmo9DWG47rNiGPIbXR42L4A8pYGzysU19pHX3cvV5FoQ2kQ5UqKDr1ocIYBVy0Lnnxr2AZaaCOY",
  "nonce": "KFB3UfHGpzKcZAuiVq3NkQ",
  "signature": "bHUTzVAkYaeXNu6Ksm5oeTGdBvVKEW5yRTqo3H7AiZKVZPqb1KEqB8j5yN_OualscV3IFDEyQJFltRUHLpW3mA"
}
```

`mesh-peers` example:

```json
{
  "type": "mesh-peers",
  "peers": [
    {
      "humanId": "9tI7mkUV94X7Yqs",
      "publicKey": "9f2a...87-character-base64url-key..."
    }
  ]
}
```

`mesh-stats` example:

```json
{
  "type": "mesh-stats",
  "stats": {
    "total": 12345,
    "today": 67,
    "days": [
      { "day": "2026-12-05", "count": 67 },
      { "day": "2026-12-04", "count": 110 }
    ],
    "startedAt": 1796400000000,
    "observedAt": 1796500000000
  }
}
```

`mesh-stats` values are display-only relay counters. `days` is newest first and bounded to
4,096 entries. A client requests fresh stats at most once per minute.

`mesh-events` example:

```json
{
  "type": "mesh-events",
  "generatedAt": 1796500000000,
  "events": [
    {
      "id": "winter-meld",
      "title": "Winter Meld",
      "description": "A long evening of one-word rounds.",
      "startsAt": 1796503600000,
      "endsAt": 1796510800000
    }
  ]
}
```

Events come only from the connected seed. An event ID is 1–64 URL-safe characters, a title
is at most 80 characters, a description at most 500, and a window at most 7 days. At most
64 events are accepted. Event snapshots are display-only and never affect identity,
routing, verification, scoring, or trust.

## Image data channel frames

After an `image-offer` is accepted, the sender and receiver open a dedicated WebRTC data
channel for that transfer. It carries no signed envelopes. Control frames are JSON and are
capped at 4 KiB; image bytes are binary chunks.

| Frame | Direction | Shape |
| --- | --- | --- |
| `meta` | sender → receiver | `{"type":"meta","size":n,"mime":"image/jpeg","flowControl":true}` |
| binary chunk | sender → receiver | Raw bytes, up to 16 KiB per chunk |
| `window` | receiver → sender | `{"type":"window","received":n}` |
| `ack` | receiver → sender | `{"type":"ack"}` |

`meta` example:

```json
{
  "type": "meta",
  "size": 1834021,
  "mime": "image/jpeg",
  "flowControl": true
}
```

`window` example:

```json
{
  "type": "window",
  "received": 262144
}
```

- `size` is a positive integer no greater than 25 MiB.
- `mime` is one of `image/png`, `image/jpeg`, `image/webp`, `image/gif`, or `image/avif`.
- `flowControl` is optional and boolean. When true, the receiver sends `window` frames after
  consuming about 64 KiB; the sender may have at most 256 KiB unacknowledged.
- The receiver sends `ack` after the complete image arrives.
- Images and audio are never cached or replayed by the relay layer.

## Further reading

- [`internet/SPEC.md`](internet/SPEC.md) — canonical base behavior, including FR-4 to FR-8
  for envelopes, `PING`, `GOING`, and relay, and FR-18 for `SIGNAL`.
- [`internet/IMPLEMENTATION_DECISIONS.md`](internet/IMPLEMENTATION_DECISIONS.md) — wire
  decisions, strict validation, TTLs, flood bounds, and the MMMM extension.
- [`mmmm/SPEC.md`](mmmm/SPEC.md) — canonical game behavior and the `MMMM` payload family.
- [`mmmm/IMPLEMENTATION_DECISIONS.md`](mmmm/IMPLEMENTATION_DECISIONS.md) — game
  implementation choices.
