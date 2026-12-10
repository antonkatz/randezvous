# Testing TODO

Last reviewed: 2026-12-09 · version 2.17.1

This file tracks the gap between the current test suite and a robust,
adversarial simulation of MMMM games. Product rules still live in
`docs/mmmm/SPEC.md`; this file only records test coverage and the next work.

## Current baseline

- `npm test` — 248 unit/integration tests in 28 files.
- Playwright group suite — 16 scripted multi-browser games in
  `tests/e2e/group/` (full rooms, splits, rematches, reloads, relay-only play,
  late joining, world canvas).
- `tests/e2e/mmmm-hostile.spec.ts` — 7 signed-envelope adversarial games
  against a real seed and a real headless WebRTC peer.
- `tests/e2e/hostile.spec.ts` — 4 base-protocol attack regressions. These do
  not exercise MMMM round rules.

## Done — adversarial gameplay suite (2026-12-09)

Harness: `tests/e2e/hostile-peer.ts` connects a correctly signed headless peer
through the real seed and can capture relayed envelopes. Tests drive an honest
browser through a natural game start, then inject signed hostile traffic.

- [x] **Forged seals** — a being outside the round roster cannot seal, and a
      matching reveal cannot open the forged commitment.
- [x] **Replay** — an exact duplicate seal is discarded without changing the
      sealed count.
- [x] **Equivocation** — a second seal from the same author cannot replace the
      first commitment; a reveal for the second word is ignored.
- [x] **Late reveals** — a round-1 reveal arriving after round 2 starts is
      dropped and the finished history keeps **lost in thought**.
- [x] **Late seals** — a seal for a finished round cannot enter the next
      round's sealed count.
- [x] **Roster churn** — repeated claims that omit the author or name changing
      fake beings cannot expand a stable confirmed pair.
- [x] **Duplication / reordering** — a reveal that arrives before its seal is
      dropped rather than buffered and accepted later.
- [x] **Start and end authorization** — an outsider cannot publish a
      `game-start` in an open room or a `round-start`/`game-end` that advances
      a live game, injects a player, or changes the result.

Run just this suite:

```sh
npm run build
npx playwright test tests/e2e/mmmm-hostile.spec.ts
```

## Next — high priority

- [ ] **Round-start timing.** A confirmed griefer can still publish the next
      round before the current reveal window is due, finalizing the open round
      with missing words. Validate the round boundary against the local phase
      and keep multi-round catch-up only on the buffered rejoin path.
- [ ] **Canonical seal ordering.** FR-7 says the canonical seal is the earliest
      `createdAt`, with ties broken by the lower canonical envelope hash. The
      app currently keeps the first seal it receives. Two peers can disagree
      when a later seal arrives first. Cover both arrival orders and add the
      canonical comparison.
- [ ] **Dictionary enforcement on reveal.** FR-7/FR-8 require every peer to
      re-check revealed words against the pinned dictionary. This is blocked
      on decisions 27–33, which require a breaking room/record field and a
      major version bump; do not implement it in 2.x without approval.
- [ ] **Unauthorized record traffic.** Extend the hostile peer to forged
      `record-offer`, `record-chunk`, `record-sign`, and `record-decline`
      messages: wrong target, wrong digest, duplicated signatures, oversized
      bodies, and a non-participant signature.

## Next — simulation depth

- [ ] **Headless game simulator.** Extract the round/game reducer from
      `src/mmmm/app.ts` so thousands of games can run without a browser.
- [ ] **Seeded property tests.** Install a property-testing library (for
      example `fast-check`) and check invariants over random rosters, words,
      timings, and message orders:
      - nonzero points imply at least one matching partner;
      - a round never ends with fewer than two seals;
      - totals only grow, and the winner is the highest total;
      - confirmed rosters converge to the largest mutually agreeing set;
      - split children preserve every player exactly once.
- [ ] **Fake clock.** Move think/reveal/final/exit-grace timers behind an
      injectable clock so deadline and timeout edges are deterministic and fast.
- [ ] **Network chaos.** Add a simulation transport that duplicates, reorders,
      delays, and drops envelopes between peers, then assert games still
      converge and records verify.
- [ ] **Bot strategies.** Cooperative, silent, late, equivocating, disconnecting,
      reconnecting, and roster-churning bots in one multi-game soak test.

## Next — routine

- [ ] Add unit tests for every newly extracted reducer function.
- [ ] Set coverage thresholds for `src/mmmm/`.
- [ ] Run at least one mutation-testing pass on scoring, roster convergence, and
      record verification.
