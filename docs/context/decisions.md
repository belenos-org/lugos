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
| 15:48 | **Test runner.** `bun test` is the everyday runner. Test files import from `vitest`, which `bun test` supports natively. Vitest, with `@vitest/coverage-v8`, runs the **same files** in the Node 22 CI job and enforces the coverage thresholds, including ≥ 85 % of branches on the core. Reason: `bun test` 1.4.5 does not measure branch coverage. A probe on 2026-11-29 reported 100 % for a branch that never ran, and its lcov had no `BRDA`/`BRF` lines. Vitest is a dev dependency only. |
| 15:48 | **The licence allow-list applies to the whole tree, dev dependencies included.** Consequence: pin `vite` 7.x (7.3.8 seen), because `vite` 8 hard-depends on `lightningcss`, which is MPL-2.0. |
| 15:48 | **Formatter and linter: Biome**. Its `noNodejsModules` rule is scoped to `packages/core` to forbid `node:*` imports. |
| 15:48 | **Remote host: GitHub** (personal account `bioinfornatics`), chosen for visibility. Creating the repository and pushing still need explicit approval. Visibility (public now or private until M3) is not yet settled. |
| 17:26 | **The repository is public from its creation.** Creating it and pushing still need an explicit "yes". |
| 17:26 | **During M0, commits go directly to `main`**, each signed off (DCO). The DCO check runs on every push. |
| 17:26 | **Deferrals.** The public API report and the package size report move to M1, the SBOM to M8, and the build tool to M1. |
| 17:26 | **M0 exit.** M0 exits on `ci-local.sh` evidence plus a defined workflow, after an independent judge and the maintainer's acceptance. The first green GitHub CI run follows the remote approval. The M0 specification in [plan.md](plan.md) is approved. |
| 17:38 | **Positioning.** What sets lugos apart: **no premium tier and no toll**. There is no paid edition, no feature behind a paywall, and no hosted gateway or service on the path between an application and its provider. lugos is **pure TypeScript** and **vendor-neutral**: it is tied to no cloud vendor and no framework vendor, and every provider, store and service is an adapter supplied by the caller. Public documentation states this on its own terms and names no other framework (decision of 14:44). |
| 17:38 | **The dependency-graph check is a custom TypeScript script** (`scripts/check-deps.ts`, no dependency), so the repository tooling stays in the project's language. dependency-cruiser was rejected. |
| 19:33 | **Delegated approval of specifications and ADRs.** The agent may approve the specification and the ADRs of milestones M2 to M8 when (a) they conform to `AGENTS.md`, the roadmap and this log, (b) an independent review found no blocking issue, and (c) each decision is summarised to the maintainer in the milestone report. The maintainer keeps: milestone acceptance; creating the remote, pushing and publishing; the npm scope; paid API calls; dependencies outside the allow-list; new product decisions; history rewrites. Whether the delegation also covers the M1 specification and ADRs 0002 and 0003 is asked separately. |
| 19:33 | **Code and test architecture requested.** The maintainer asked that the code follow the best practices for this kind of component: clean code, hexagonal architecture, TDD, BDD and others. The answer is [ADR 0003](../decisions/0003-code-and-test-architecture.md) (proposed). |
| 22:08 | **M0 is accepted** by the maintainer. Its last task, T7 (public repository and first CI run), is approved. |
| 22:08 | **The M1 specification and ADRs 0002 and 0003 are approved**; the delegation of 19:33 also covers M1. |
| 22:08 | **Mechanical checks for agent rules.** M1 T2 adds three cheap checks (FR-A5): no `utils` or `helpers` module; no `Date`, `performance`, `Math.random` or `crypto` in the core runtime outside the `Clock` and `IdGen` implementations; no module mocking or `globalThis.fetch` assignment in tests. Reason: a rule an agent must follow holds reliably only when a check enforces it. |
| 22:08 | **Beads tracks tasks** in this repository (prefix `lugos`, storage-only setup: no generated agent instructions, no Beads git hooks). `plan.md` keeps the specifications; Beads holds the task graph and its state. |
| 22:08 | **Entire records agent sessions** as local checkpoints (Claude Code hooks, git hooks). Telemetry is off, as lugos promises. Session logs are **not pushed**: the repository is public and transcripts contain private notes. Publishing them, for example to a separate private repository, needs a new decision. Goose sessions are not captured, because Entire 0.13.4 has no goose integration. |
| 22:08 | **Autonomy.** Before asking the maintainer a question, the agent identifies the domains the question touches and asks what the best practitioners of those domains would do. If that settles it, the agent decides, records the decision and continues. It asks only for what `AGENTS.md` reserves to the maintainer and for genuine product choices. |
| 23:10 | **(agent) A failed run's `result` resolves; it does not reject.** `RunResult` carries either `stopReason` or `error`. Reason: expected outcomes are values (ADR 0003, section 4), and a rejected promise would be a second channel next to `run.error`. |
| 23:10 | **(agent) `denyNetwork` instances stack.** A scoped instance saves the installed one and `restore()` puts it back, in reverse order. It is the classic save/restore pattern and gives the isolation ADR 0002 asks for without a handle on the suite instance. |
| 23:10 | **(agent) The runtime assigns interrupt request ids** from `IdGen` (T7). A middleware returns an interrupt without an id. Reason: ids come from `IdGen` only (AGENTS.md). |
| 23:40 | **(agent) A step includes the tool calls its reply triggers.** At `maxSteps`, the last step's tool calls still run before the run ends with `max_steps`. Per step, `usage` comes before the `tool.call` events. |
| 23:40 | **(agent) Provider failures are values.** A failed request yields an `error` stream part holding a `ProviderError`; only an abort rejects, with `signal.reason`. `Retry-After` is honoured in seconds up to 60 s; backoff is 0.5 s doubled per retry, capped at 8 s, minus up to 25 % jitter. |
| 23:40 | **(agent) `recordReplay` honours an already-aborted signal** by rejecting with its reason, like `fetch`, so a provider over cassettes meets the `ModelPort` abort contract. |
| 00:20 | **(agent) Budget details.** The input bound is `requestByteLength` of the request without its `maxOutputTokens`. The cost check is `spent + worst cost ≤ maxCost`, summed in the same order as `resultFromEvents`. When `maxSteps` and a budget limit are reached at the same boundary, the run stops with `max_steps`. Without an output or cost limit, a request carries no `maxOutputTokens`, and a missing output count is charged 0, marked `estimated`. |
| 00:20 | **(agent) Provider details.** `ProviderError` has the single code `provider_error`; callers branch on `status`, `retryable` and `providerCode`. Transcription always asks for `verbose_json` (the port has no flag for segments). Embeddings are requested as floats and placed by their `index`. |
| 00:50 | **(agent) Abort and failure charging.** An aborted model call is charged (reported usage, else its worst case marked `estimated`): the request was sent, so `maxCost` stays unbypassable. An abort outside a model call charges nothing. A failed model call (`run.error`) is not charged: the run ends there, so no later call can exceed `maxCost`, and providers usually do not bill failed requests. |
| 00:50 | **(agent) Multipart cassettes store file parts as size and SHA-256 only**, never the bytes: cassettes stay small, carry no user audio, and remain meaningful for the secret scan. Matching is field by field, independent of the boundary. |
| 01:30 | **(agent) Middleware details.** `guide` replaces a tool result with a value holding the feedback; `deny` gives a denied result holding the reason. `beforeModel` runs before `step.started` and before the budget check. `beforeTool` runs before `needsApproval`, whose predicate receives the validated input. A middleware `interrupt` carries a reason; the runtime assigns the request id. One `interrupt` event per request, then `run.finished`. |
| 01:30 | **(agent) Invariant 1 wins over throwing.** A middleware that throws, and an `interrupt` from an `after*` hook (a `LugosConfigError`), end the run with `run.error` carrying the error's name and code; `result` resolves. Reason: every run ends with exactly one terminal event, and expected outcomes are values. |
| 01:30 | **(agent) Budgets hold across resume.** `SerializedRunState` carries what the run has spent (usage and cost) and its step count; a resumed execution enforces the limits from there. Each execution's `RunResult` folds its own events. Reason: otherwise interrupting and resuming would bypass `maxCost`. |

## Consequences to keep in mind

- **Licence status.** CeCILL-C is recognised as free by the FSF but is **not OSI-approved** (SPDX `isOsiApproved: false`). The maintainer chose it knowingly. Do not describe lugos as "OSI-approved".
- **What the licence requires.**
  - CeCILL-C is a weak copyleft that applies **per file**. Applications may use lugos under any licence, but modifications to lugos's own files stay under CeCILL-C.
  - It is governed by French law. The English and French texts are both authentic.
- **Dependency licences.** Dependencies keep their own licences. Allowed ones are listed in `AGENTS.md`.
- **The criterion "100 % free" applies to the whole dependency tree.** A dependency that bundles a hosted gateway, even if never called, is refused. Example: `@ai-sdk/gateway` and `@vercel/*`, which the `ai` package installs unconditionally.
- **This ban is not about licences.** `ai`, `@ai-sdk/gateway` and `@ai-sdk/openai-compatible` are all Apache-2.0. They are refused under the rule "no hosted default, no implicit network call": the gateway is called as soon as a model is given as a string. The licence scan therefore has two parts: an SPDX allow-list, and a deny-list of package names. `@ai-sdk/provider` and `@ai-sdk/openai-compatible` remain usable, because they do not pull in the gateway.

## Open questions for the maintainer (to settle in M0)

1. ~~Remote host and visibility~~: GitHub, public from creation (settled at 15:48 and 17:26).
2. npm scope `@lugos`: reserve it now or at first publication?
3. MVP scope: confirm that the MVP is M1 to M3 (see [plan.md](plan.md)).
4. ~~Who reviews~~: the maintainer reviews each milestone exit. During M0, commits go directly to `main` (17:26). Revisit for later milestones.
5. ~~Dependency-graph check~~: a custom TypeScript script (17:38).
