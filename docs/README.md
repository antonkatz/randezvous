# Documentation

Two products share this repository and one peer-to-peer base.

## Protocol reference

- [`MESSAGES.md`](MESSAGES.md) — every wire message type with payload examples, from
  `GOING` and `PING` through `SIGNAL`, `MMMM`, bootstrap, mesh control, and image transfer
  frames.

## internet — the base

- [`internet/SPEC.md`](internet/SPEC.md) — canonical product specification.
- [`internet/AGENT_BRIEF.md`](internet/AGENT_BRIEF.md) — implementation handoff.
- [`internet/IMPLEMENTATION_DECISIONS.md`](internet/IMPLEMENTATION_DECISIONS.md) — decisions
  where the base spec is silent.
- [`internet/FUTURE_SPEC.md`](internet/FUTURE_SPEC.md) — deferred base features.
- [`internet/SPEC_v0.md`](internet/SPEC_v0.md) — previous base spec, reference only.

Served at `/internet/`. Source lives in `src/internet/`.

## MMMM — the game

- [`mmmm/SPEC.md`](mmmm/SPEC.md) — canonical game specification.
- [`mmmm/IMPLEMENTATION_DECISIONS.md`](mmmm/IMPLEMENTATION_DECISIONS.md) — decisions made
  while building the game.

Served at `/mmmm/`. Source lives in `src/mmmm/`. The game is playable against the spec.

## Archive

[`../archive/`](../archive/README.md) preserves the previous RDZ implementation. Nothing
there is built or tested.
