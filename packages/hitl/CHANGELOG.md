# @lugos/hitl

## 0.9.0

### Minor Changes

- 8a23e45: First `@lugos/hitl` API: `createApprovals({ store, clock })` returns an `ApprovalDesk` that records the requests of a run's `interrupt` events as `pending` with assignees, `createdAt` and `expiresAt` (the run's latest state stored once), reads them with `get`, answers them idempotently (`ok`, `conflict`, `expired` or `missing`, with `approved`, `edited` and `denied` statuses), lists an assignee's pending requests by creation time with `queue`, and returns `resumeOptions(runId)` once every request of the run's latest state is answered, claiming the run so it resumes once. Expiry needs no timer: an overdue request reads as `expired` and resumes as denied with the reason `expired`. A stored record of another run or tool call never answers a request: it resumes as denied. `memoryApprovalStore()` is the reference in-memory `ApprovalStore`, with `toJSON()` and `memoryApprovalStore.fromJSON(json)` to simulate a restart.
- 3263b66: Approval requests carry the tool's effect, and records keep the request's own reason. `@lugos/core` adds `ApprovalRequest.effect`, set for a request about a tool call (`needsApproval` or a `beforeTool` interrupt) and absent for a `beforeModel` interrupt, and `ApprovalRecord.requestReason`, distinct from the answer's `reason`; `Effect` is now declared next to `ToolCall`, with the same export. `@lugos/hitl` `record` fills `effect` and `requestReason`. `@lugos/testing` adds an `approvalStoreContract` case checking that a store keeps `effect` and `requestReason` through `answer` and every read. Breaking for third-party `ApprovalStore` adapters: a store that drops either field now fails the contract.
- d3ee5da: `@lugos/hitl`: `desk.runAgent(runId)` reads the agent name recorded in a run's stored state, or `undefined` when the store holds none, without claiming the run. `@lugos/elysia` uses it with the lookups, so a resume posted to another agent's route gets 404 before any answer is written and the requests stay pending; the `resumeOptions` agent check stays as a second guard. A throwing `actor` hook or approval desk on `GET /approvals` now gives a generic 500 instead of a response carrying the thrown message.
- 5068f0e: Add `askTool` (MCP 2026-07-28 form elicitation) and `checkElicitation`. The desk records elicitation requests with `asker` (assigned to the asker alone; `LugosConfigError` without it) and stores `elicitation`, `content` and `action`. `answer` returns `{ kind: 'forbidden' }` for a non-assignee and `{ kind: 'invalid' }` for an answer that does not fit its request, writing nothing; declined and cancelled answers keep MCP's `action` with reason `declined` or `cancelled`. `resumeOptions` returns the claimed `version`, and the new `release(runId, version)` gives up a claim whose run could not start.
- e60853d: Durable runs: `createApprovals({ store, clock, runs: { store, ids, leaseMs } })` returns a `DurableDesk` that keeps run state in a `RunStore` under leases, with `durableRun()` for new runs. `resumeOptions` acquires a lease, gives `durable`, recovers stranded runs and answers `unrecorded` or `ended`. `release` frees a lease, and `record` refuses a run without a record. Unknown-outcome requests keep `outcomeUnknown` and refuse an edited `input`. Adds `memoryRunStore()` and the types `DurableDesk`, `DurableReadiness` and `DurableRuns`. `ResumeReadiness` gains the `unrecorded` and `ended` reasons, which consumers must handle.
- 0dbe55b: Add `runStatus(record, now)`, which reads a run's status (`running`, `stranded`, `interrupted`, `finished` with its stop reason and output, or `failed` with its error) from its run record, and `mcpTaskStatus` and `a2aTaskState`, which map it to the MCP Tasks extension's `TaskStatus` (2026-07-28) and to A2A 1.0.1's `TaskState`, with the types `RunStatus`, `FinishedStopReason`, `McpTaskStatus` and `A2aTaskState`.
- 7e0fb72: Export `parseElicitation(params)`, the check of MCP's form elicitation parameters that the `ask` tool already applies, so `@lugos/mcp` can check a server's form before interrupting.
- lugos 0.9.0, the first published release. Every `@lugos/*` package shares one version. The public API is the one 1.0 will freeze, but 0.9 makes no stability promise yet: until 1.0.0, a breaking change is a minor release and anything else a patch, as [docs/versioning.md](https://github.com/belenos-org/lugos/blob/main/docs/versioning.md) says. Each package has a guide in `docs/guides/`, and `docs/standards.md` lists the standards it follows and their versions. Each archive ships its licence texts and a CycloneDX SBOM.
- 217eaa2: Every type named in a public signature is now exported by its entry point, so callers can name it (ADR 0013, section 1): `ApprovalPredicate`, `CheckpointPoint` and `ToolOutcome` from `@lugos/core`; `DeskOptions`, `InterruptEvent` and `Parsed` from `@lugos/hitl`; `Fetch` from `@lugos/mcp` and `@lugos/a2a`; `JsonObject` and `MaxTokensField` from `@lugos/provider-http`. `check-api` now fails when an entry point's export names a type that entry point does not export.

### Patch Changes

- 2d79fda: Create the `@lugos/tools`, `@lugos/rag`, `@lugos/hitl` and `@lugos/evals` packages. They export nothing yet; their M2 API follows.
- 463bf59: `@lugos/hitl`: `desk.resumeOptions(runId, { agent })` reads a run recorded by another agent as `missing`, before claiming it, so the run stays resumable by its own agent. `@lugos/elysia` passes the served agent's name, so a resume posted to another agent's route gets 404 instead of resuming the run with that agent's tools.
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
- Updated dependencies [c8a4578]
- Updated dependencies [c8a4578]
- Updated dependencies [3263b66]
- Updated dependencies [b2f37db]
- Updated dependencies [ad1776c]
- Updated dependencies [7b950d3]
- Updated dependencies [307b7dc]
- Updated dependencies [c07e7fc]
- Updated dependencies [2dc061d]
- Updated dependencies [c973b5c]
- Updated dependencies [d57bea3]
- Updated dependencies [538b5cc]
- Updated dependencies
- Updated dependencies [217eaa2]
- Updated dependencies [ca9e814]
- Updated dependencies [bbe3828]
- Updated dependencies [3cfd00a]
  - @lugos/core@0.9.0
