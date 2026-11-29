# Decisions log

Every decision below was taken by the maintainer (Jonathan Mercier) on 2026-11-29. Times are CET. Do not reopen a decision silently: if new evidence challenges one, write it down and ask.

| Time | Decision |
|---|---|
| 14:06 | Backend and agent services of the first consumer use **Elysia on Bun**. Web applications use **Nuxt**. The AI provider is **Scaleway Generative APIs** (Paris region). The component catalogue is **Storybook**. The article editor is an in-house open-source library. |
| 14:23 | The agent SDK must be **100 % free/open source**: no enterprise folders, no source-available or Elastic/SSPL/BUSL parts, no features reserved to a hosted service, no telemetry imposed. Otherwise "we hit the limits quickly". If no existing framework qualifies, build one in TypeScript. |
| 14:44 | **Go for an in-house agent SDK.** It has its own folder, an English `README.md` that describes the features as an original design, and an `AGENTS.md`. |
| 14:44 | **Licence: CeCILL-C v1.0**, the CeCILL licence dedicated to libraries and components (SPDX `CECILL-C`). It replaces the Apache-2.0 initially proposed. |
| 14:44 | **Public documentation does not mention the frameworks that inspired the design.** Features are presented on their own terms. |
| 14:52 | Name `tesso` (Italian "I weave"; short, international); superseded at 15:21. The first working name, `trame`, collided with a well-known Python framework. |
| 14:59 | The SDK is developed **in a separate, parallel session**. This folder is that session's context. |
| 15:21 | **Name: `lugos`**: the maintainer wants a Latin, Gaulish or Celtic name with an international sound. *Lugus/Lugos* is the Gaulish god "master of all arts" (Lugdunum, Lyon), and the name echoes the Greek *logos*. Packages: `@lugos/*`. |

## Consequences to keep in mind

- **Licence status.** CeCILL-C is recognised as free by the FSF but is **not OSI-approved** (SPDX `isOsiApproved: false`). The maintainer chose it knowingly. Do not describe lugos as "OSI-approved".
- **What the licence requires.**
  - CeCILL-C is a weak copyleft that applies **per file**. Applications may use lugos under any licence, but modifications to lugos's own files stay under CeCILL-C.
  - It is governed by French law. The English and French texts are both authentic.
- **Dependency licences.** Dependencies keep their own licences. Allowed ones are listed in `AGENTS.md`.
- **The criterion "100 % free" applies to the whole dependency tree.** A dependency that bundles a hosted gateway, even if never called, is refused. Example: `@ai-sdk/gateway` and `@vercel/*`, which the `ai` package installs unconditionally.

## Open questions for the maintainer (to settle in M0)

1. Remote host: GitHub (personal account) or GitLab? Public from day one, or private until M3?
2. npm scope `@lugos`: reserve it now or at first publication?
3. MVP scope: confirm that the MVP is M1 to M3 (see [plan.md](plan.md)).
4. Who reviews: the maintainer reviews each milestone exit. Between exits, does the session merge freely to `main`, or work through merge requests?
