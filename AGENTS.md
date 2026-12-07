# Agent instructions

Rules for any agent working in this repository. Product behavior lives in
`docs/internet/SPEC.md` (base canonical), `docs/internet/AGENT_BRIEF.md` (base
implementation handoff), `docs/internet/IMPLEMENTATION_DECISIONS.md` (decisions
where the base spec is silent), and `docs/mmmm/SPEC.md` (game canonical).
`docs/mmmm/IMPLEMENTATION_DECISIONS.md` records game decisions. This file only
carries repo-wide working rules; if it ever conflicts with a spec, the spec wins
and this file should be corrected.

## Layout

- The base product is the **internet** and lives at `/internet/` in the URL and
  in `src/internet/` in source.
- The game is **MMMM — Massively Multiplayer Mind Meld** and lives at `/mmmm/`
  in the URL and in `src/mmmm/` in source.
- The site root lands on MMMM by redirecting `/` to `/mmmm/`. The base keeps its
  direct entry at `/internet/`.
- The game may import base modules. The base must never import game modules and
  must remain complete without `src/mmmm/`.
- Browser-local storage names such as the IndexedDB database `rdz` stay stable
  for data compatibility even though the base URL moved.

## Versioning

- **The working tree must not move past major version 3.** A 4.x or higher
  version requires a direct instruction from the user, even for a breaking
  protocol or stored-data change.
- **No major version bump without the user's explicit say.** Only a direct
  instruction from the user authorizes a 3.x bump; never infer one from the
  size or breakage of a change.
- **Bump the version on every commit.** No commit lands without a version bump.
- The version lives in `package.json` (`version`) and must stay mirrored in
  `package-lock.json` (the top-level `version` and the `packages[""]` entry).
  Update all three fields together; `npm install --package-lock-only`
  reconciles the lock file if you prefer.
- Choose the segment by the change in the commit:
  - **patch** — fixes, refactors, tests, docs, and anything else by default;
  - **minor** — a new user-facing feature or behavior change, including a
    breaking change when no major bump has been explicitly approved;
  - **major** — only with the user's explicit approval.
- The bump travels **in the same commit** as the change it describes. Never
  create a version-only commit, and never leave a bump for a later commit.
- The UI shows this version as a faded stamp in the top-right corner
  (`src/internet/app.ts` and `src/mmmm/app.ts` read `package.json` at build
  time), and the e2e suite reads it from `package.json` at runtime. Do not
  hardcode the version anywhere else; bumping `package.json` is the only edit
  needed.
- When in doubt about which segment to bump, bump the patch version and note
  the reasoning in the commit message.
