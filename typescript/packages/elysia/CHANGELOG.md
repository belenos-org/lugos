# @lugos/elysia

## 0.9.0

### Minor Changes

- be75a0e: First `@lugos/elysia` API: `lugos({ agents, start, approvals, activities, prefix })` returns an Elysia plugin serving each agent over AG-UI at `POST <prefix>/agents/:name/runs` (new runs and resumes) and, with `approvals`, the actor's queue at `GET <prefix>/approvals`. Answers are written only by a resume, in a fixed order: the actor before any lookup, `canAnswer` (only `true` consents) for every entry, then `start`, and nothing is written until every check passed. Resumed runs are detached from the client, a partial resume lists the requests still pending, and `approvals` fails closed: a missing `actor`, `canAnswer` or `assign` throws `LugosConfigError`. Elysia `>=1.4.32 <2` is a peer dependency.
- 7a4fefb: Add `conversations` (a `ConversationStore` passed to every agent's handler). Bind elicitations to their asker: when a run interrupts, `actor` resolves the asker from the request that raised it (a `Response` or throw ends the run with `interrupt_not_recorded`, recording nothing), and `assign` receives a second argument `{ request, actor }`. Elicitation resumes take MCP's `ElicitResult` (`{ action: 'accept', content }` checked with `checkElicitation`, or `{ action: 'decline' | 'cancel' }`); invalid payloads get 400 and answers from anyone but the asker get 403, before `canAnswer`, writing nothing. A claimed run that fails to start is released, so the same resume can be retried. Breaking: `assign`'s signature gains the context argument, and the new-run path now calls `actor` when a run interrupts.
- 6c0f8bf: Durable runs: with a desk created with `runs`, a resume runs under the desk's `durable` save port. A resend after the process died recovers the run once its lease expires; 409 now means a live lease or an ended run. Interrupts saved but never recorded are recorded again through `actor` and `assign`. Unknown-outcome requests (`outcome_unknown`) take the approval payloads, and an `input` gets 400 before anything is written. A pending one is listed again with its kind. New runs become durable when `start` returns `durable: desk.durableRun()`.
- lugos 0.9.0, the first published release. Every `@lugos/*` package shares one version. The public API is the one 1.0 will freeze, but 0.9 makes no stability promise yet: until 1.0.0, a breaking change is a minor release and anything else a patch, as [docs/versioning.md](https://github.com/belenos-org/lugos/blob/main/docs/versioning.md) says. Each package has a guide in `docs/guides/`, and `docs/standards.md` lists the standards it follows and their versions. Each archive ships its licence texts and a CycloneDX SBOM.
- 6cbc8e7: `@lugos/provider-http` no longer merges streamed tool calls that carry no `index`: a fragment with a new `id` starts a new call, and a fragment with neither `index` nor `id` continues the last call. `@lugos/elysia` calls `approvals.canAnswer(actor, record, answer)` with the answer each resume entry gives, `{ answer: 'approved', input? }` or `{ answer: 'denied', reason? }`, so an application can let an actor approve without editing the tool input, or refuse denials. A `canAnswer` that ignores the new parameter keeps working unchanged.

### Patch Changes

- c668ba5: `lugos({ agents })` throws `LugosConfigError` naming the shared name when two agents have the same `defineAgent` name. A run resumes only on the route of the agent whose name its stored state records, so two agents sharing a name would accept each other's resumes.
- d3ee5da: `@lugos/hitl`: `desk.runAgent(runId)` reads the agent name recorded in a run's stored state, or `undefined` when the store holds none, without claiming the run. `@lugos/elysia` uses it with the lookups, so a resume posted to another agent's route gets 404 before any answer is written and the requests stay pending; the `resumeOptions` agent check stays as a second guard. A throwing `actor` hook or approval desk on `GET /approvals` now gives a generic 500 instead of a response carrying the thrown message.
- 69a659e: Create the `@lugos/ag-ui`, `@lugos/a2ui` and `@lugos/elysia` packages. They export nothing yet; their M3 API follows.
- 463bf59: `@lugos/hitl`: `desk.resumeOptions(runId, { agent })` reads a run recorded by another agent as `missing`, before claiming it, so the run stays resumable by its own agent. `@lugos/elysia` passes the served agent's name, so a resume posted to another agent's route gets 404 instead of resuming the run with that agent's tools.
- cd9ec76: A resume now stops with 400 or 403 when the approval desk refuses an answer as `invalid` or `forbidden` while writing it, instead of going on. An `expired` outcome still resumes the request as denied with the reason `expired`.
- b2575a4: Document that the `carry` of an ask returned with `toolElicitation` reaches no client, and that stores of run state, and raw interrupt events, hold it.
- 36a76d4: README: the minimal example's `start` hook now serves a resume (`resuming: true` needs no input), instead of answering it 400.
- 3cfd00a: Every package declares `"engines": { "node": ">=22" }`, the oldest Node line it is tested on. CI now also runs the test suite on Node 24 and Node 26. Bun is not declared in `engines`, because package managers do not enforce that key; the README states the supported Bun version.
- Updated dependencies [8d9f573]
- Updated dependencies [b83dd44]
- Updated dependencies [f3f1a10]
- Updated dependencies [37cda99]
- Updated dependencies [a9107a9]
- Updated dependencies [9e0efdd]
- Updated dependencies [1f18c71]
- Updated dependencies [89274f4]
- Updated dependencies [64c8437]
- Updated dependencies [c8a4578]
- Updated dependencies [8a23e45]
- Updated dependencies [2d79fda]
- Updated dependencies [c8a4578]
- Updated dependencies [c8a4578]
- Updated dependencies [312186e]
- Updated dependencies [bfa4a82]
- Updated dependencies [3263b66]
- Updated dependencies [d3ee5da]
- Updated dependencies [69a659e]
- Updated dependencies [463bf59]
- Updated dependencies [9a0321d]
- Updated dependencies [b2f37db]
- Updated dependencies [ad1776c]
- Updated dependencies [7b950d3]
- Updated dependencies [307b7dc]
- Updated dependencies [5068f0e]
- Updated dependencies [210c590]
- Updated dependencies [c07e7fc]
- Updated dependencies [2dc061d]
- Updated dependencies [e60853d]
- Updated dependencies [0dbe55b]
- Updated dependencies [b2575a4]
- Updated dependencies [c973b5c]
- Updated dependencies [7e0fb72]
- Updated dependencies [d57bea3]
- Updated dependencies [538b5cc]
- Updated dependencies
- Updated dependencies [217eaa2]
- Updated dependencies [ca9e814]
- Updated dependencies [bbe3828]
- Updated dependencies [3cfd00a]
  - @lugos/core@0.9.0
  - @lugos/ag-ui@0.9.0
  - @lugos/hitl@0.9.0
