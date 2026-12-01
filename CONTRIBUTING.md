# Contributing to lugos

Thank you for helping. Read [AGENTS.md](AGENTS.md) first: it is the engineering contract for every contributor, human or AI agent, and it points to the `AGENTS.md` of each folder, which you read before changing that folder. This page covers the practical steps.

## Licence and sign-off (DCO)

- lugos is released under CeCILL-C v1.0. By contributing, you agree that your contribution is released under the same licence.
- Your contribution becomes an *Integrated Contribution* (CeCILL-C, Article 1): you keep your rights over it (Article 6.2), and it is distributed under CeCILL-C as part of lugos (Article 5.3.2). Git authorship plus the DCO sign-off record your name and the date of your change (Article 5.2).
- Every commit must carry a `Signed-off-by:` line certifying the [Developer Certificate of Origin 1.1](https://developercertificate.org/). Add it with `git commit -s`. CI refuses commits without it.
- Every source file (`.ts`, `.tsx`, `.js`, `.mjs`, `.cjs`) starts with these two lines, in this order (the [REUSE](https://reuse.software/) convention), after a shebang if there is one:

  ```ts
  // SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
  // SPDX-License-Identifier: CECILL-C
  ```

  Use them unchanged in new files: the copyright line names the maintainer and the contributors as a group, and Git history records who wrote what. `bun scripts/add-copyright.ts` adds a missing copyright line, and `bun run spdx` checks both lines.
- Every `package.json` declares `"license": "CECILL-C"`, and every package directory holds byte-identical copies of the root `LICENSE` and `LICENSE.fr`, listed in its `files`, so that each npm archive carries the licence text. `bun run spdx` fails when a copy is missing or differs: copy the root files again.

## Workflow

1. **Test first.**
   - Write a failing test and check that it fails for the right reason.
   - Write the smallest change that makes it pass, then refactor.
   - Test files import `describe`, `it`, `expect` and `vi` from `'vitest'`. They run under `bun test` and under Vitest on Node 22.
2. **Keep tests deterministic.** Inject the clock, ids and model. Tests never use the network, wall-clock time or randomness.
3. **Run every gate before you commit.** You need podman (or set `CONTAINER=docker`):

   ```sh
   scripts/ci-local.sh all
   ```

   It runs, in pinned containers and offline after install:

   - format and lint (Biome);
   - type-checking;
   - licence, SPDX and dependency-graph checks;
   - `bun test`;
   - Vitest with coverage (core: at least 90 % of lines and 85 % of branches).
4. **Add a changeset** (`bunx changeset`) when a package's public behaviour or API changes.
5. **Write commits that are small and focused.** Use an imperative English subject, and add the `Signed-off-by` line.

## Dependencies

- Allowed licences, for the whole tree including development tools: MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, 0BSD, CeCILL-B and CeCILL-C.
- `@ai-sdk/gateway` and `@vercel/*` are refused whatever their licence. So is any dependency that calls home or bundles a hosted service.
- Dependencies are pinned to exact versions, and `bun.lock` is committed.
- Allowed edges between packages live in [`dependency-graph.json`](dependency-graph.json). A new package needs an ADR in [`docs/decisions/`](docs/decisions/).

## Security

Never put secrets, tokens or personal data in code, tests, fixtures or issues. Report vulnerabilities privately: see [SECURITY.md](SECURITY.md).
