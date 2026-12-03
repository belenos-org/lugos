# M13 — first tests observed red at 5fedb32 (FR-CTX28)

Each capability's first acceptance test was written before its code and run while the source of
its package was still the source at `5fedb32` (the M13 specification's baseline), so that it failed
on its own assertion before any behaviour was written. The same record is in the notes of the Beads
tasks `lugos-8vy.2` to `lugos-8vy.11`, written before the code. The column "Missing at 5fedb32"
names an element of the API snapshot that `5fedb32` lacked and that the snapshot has once the
capability is built.

| Capability | Criterion | First test | Snapshot | Missing at 5fedb32 | First failing assertion |
|---|---|---|---|---|---|
| The hook | FR-CTX1 | `packages/core/test/acceptance/prepare-model.test.ts` | `api/core.d.ts` | `prepareModel?(ctx: PrepareContext<Context>` | `toEqual` on the call log: no `first:1`, `second:1`, `first:2` or `second:2` before each `step.started` |
| The system check | FR-CTX4 | `packages/core/test/acceptance/prepare-model.test.ts` | `api/core.d.ts` | `export type PreparedRequest` | `toEqual` on the run errors of the first case with a forbidden operation: `[]` instead of `['request_invalid']` |
| The request checks | FR-CTX5 | `packages/core/test/acceptance/prepare-model.test.ts` | `api/core.d.ts` | `export type PrepareContext` | `toBe` on the error code of the run whose hook adds a tool: undefined instead of `request_invalid` |
| Recovery's worst case | FR-CTX29 | `packages/core/test/acceptance/prepare-model.test.ts` | `api/core.d.ts` | `prepareModel?(ctx: PrepareContext<Context>` | `toEqual` on the recovered events: usage `{ inputTokens: 0, outputTokens: 0, estimated: true }` instead of the untransformed bound 3,132 and the 50 output tokens left |
| `tool_not_offered` | FR-CTX8 | `packages/core/test/acceptance/tool-not-offered.test.ts` | `api/core.d.ts` | `'tool_not_offered'` | `toEqual` on the tool results of the run whose hook offers only `a`: both calls to `b` returned `b done` instead of an error coded `tool_not_offered` |
| Usage reports | FR-CTX9 | `packages/core/test/acceptance/tool-usage.test.ts` | `api/core.d.ts` | `reportUsage?(usage: ReportedUsage): void` | `toEqual` on the usage events: the tool's sum `{ inputTokens: 11, outputTokens: 6, cachedInputTokens: 2 }` absent |
| Usage reports | FR-CTX30 | `packages/core/test/acceptance/tool-usage.test.ts` | `api/core.d.ts` | `reportUsage?(usage: ReportedUsage): void` | `toHaveLength` on the tool's charges across the killed and the recovered executions: 0 instead of 1 |
| Compaction | FR-CTX12 | `packages/context/test/acceptance/compaction.test.ts` | `api/context.d.ts` | `compaction` | `toEqual` on request 6's messages: the planned transcript instead of `[system, summary, …tail]` |
| Compaction | FR-CTX32 | `examples/compacted-thinking/compacted-thinking.test.ts` | `api/context.d.ts` | `compaction` | `toEqual` on the Messages body's first message: the run's input instead of the user summary |
| Selection | FR-CTX15 | `packages/context/test/acceptance/tool-selection.test.ts` | `api/context.d.ts` | `toolSelection` | `toEqual` on the requests' tool names: `a`, `b`, `c`, `d` instead of `a`, `b`, `c` |
| Redaction | FR-CTX16 | `packages/context/test/acceptance/redaction.test.ts` | `api/context.d.ts` | `redaction` | `toEqual` on the second request's messages: the marker unreplaced in the user text, the assistant text, the tool call's string leaf and the tool result |
| Redaction | FR-CTX17 | `packages/otel/test/acceptance/redact.test.ts` | `api/otel.d.ts` | `readonly redact?: Redact` | `toEqual` on the agent span's `gen_ai.input.messages`: the marker unreplaced |
| The todo tool | FR-CTX19 | `packages/tools/test/acceptance/todo-tool.test.ts` | `api/tools.d.ts` | `todoTool` | `toEqual` on the first two tool results: `null` instead of the three-item and two-item lists sent |
| The agent tool | FR-CTX21 | `packages/tools/test/acceptance/agent-tool.test.ts` | `api/tools.d.ts` | `agentTool` | `toBeGreaterThan` on the index of the `usage` event carrying the child's 70 output tokens: -1, absent |
| The agent tool | FR-CTX22 | `packages/tools/test/acceptance/agent-tool.test.ts` | `api/tools.d.ts` | `AgentToolOptions` | `toEqual` on the parent's interrupt events: `[]` instead of one `interrupt` |
| Cache hints | FR-CTX25 | `packages/provider-http/test/acceptance/cache-hints.test.ts` | none | none: no source line changes | none: the test is new and passes, as FR-CTX28 allows; it documents existing behaviour |

Notes:

- T3's test (FR-CTX8) ran red at `55787f7`, T2's commit, whose core refuses no hidden tool.
- T4's tests ran red at `1997412`, T3's commit, whose tool context has no reporter: FR-CTX9 and
  FR-CTX30 as above, FR-CTX10 (`toEqual` on the next request's `maxOutputTokens`: 95 instead of
  35) and FR-CTX11 in `packages/otel/test/acceptance/tool-usage.test.ts` (`toBe` on the agent
  span's input tokens: 31 instead of 131).
- The core's source at `8560cbb`, where T2's tests ran red, is the source at `5fedb32`
  (`git diff 5fedb32 8560cbb -- packages/core` is empty). Bun runs the tests without type-checking,
  so the hook was present on the middleware objects and ignored by the loop.
- T2's other criteria also ran red on their assertions there: FR-CTX2 (`toBe` on the hook runs
  after the resume: 0 instead of 1), FR-CTX6 (`toHaveLength` on the model calls of the run whose
  untransformed request does not fit: 0 instead of 1), FR-CTX7 (`toEqual` on the run errors: `[]`
  instead of the hook's error coded `x`) and FR-CTX31 (`toEqual` on the commands after
  `beforeModel` proceeds: a `save` instead of one `prepare-model` command).
- FR-CTX3 is a non-regression criterion: its test passes at `5fedb32` by construction, and its
  expected requests are those that `5fedb32` sends.
- The context package did not exist at `5fedb32`. T5's tests ran at `d93fa56`, T4's commit, with
  the package skeleton and stubs of the final signatures (`redaction` and `toolSelection` return a
  `prepareModel` that passes the request through, `redactMessages` copies the messages), and
  failed on their assertions as recorded above. FR-CTX26's test in `scripts/test/deps.test.ts`
  failed before the graph entry: `toEqual` on the check of the clean package, which reported
  `@lugos/context: not listed in dependency-graph.json` instead of no violation.
- T6's tests ran at `40dc121`, T5's commit, with a stub of `compaction` of the final signature
  whose `prepareModel` passes the request through: FR-CTX12 and FR-CTX32 as above, FR-CTX13
  (`toEqual` on case 0's second message: the run's input instead of the summary) and FR-CTX14
  (`toEqual` on the `onUsage` reports: `[]` instead of one report at step 3).
- T7's tests ran at `ecd8afd`, T6's commit, with a stub that only declared `TraceOptions.redact`
  and exported `Redact` and `RedactWhere` from otel, never applying them: FR-CTX17 as above, and
  FR-CTX18 in `examples/shared-redaction/shared-redaction.test.ts` (`not.toContain` on the span
  attributes, which held the secret).
- T8's test ran at `bc592fd`, T7's commit, with a stub of `todoTool` of the final signature that
  returns a `read`, idempotent tool whose `execute` returns `null` and an empty middleware:
  FR-CTX19 as above.
- T9's tests ran at `b8fc669`, T8's commit, with a stub of `agentTool` of the final signature whose
  `execute` returns `null`: FR-CTX21 and FR-CTX22 as above, FR-CTX20 (`toEqual` on the tool
  result: `null` instead of `"done"`), FR-CTX23 (`toHaveLength` on the child's tool executions: 0
  instead of 1) and FR-CTX24 (`toEqual` on the contexts the child's tool received: `[]` instead of
  `[{ depth: 1 }]`).
- T10's test (FR-CTX25) ran at `b8fc669`, T8's commit, and passed with no source change: the cache
  hints are `body` fields the provider already sends. Without the field, the recorded Messages
  session finds no matching cassette and the test fails on `cachedInputTokens`. The usage test
  `packages/provider-http/test/usage/use-a-provider-prompt-cache.test.ts` documents the same.
- T11's evidence test, `scripts/test/m13-evidence.test.ts`, ran at `d82015b`, the last code commit,
  before the documentation: FR-CTX27 failed on its glossary assertion (`toEqual` on the missing
  rows: the 13 rows of ADR 0016's consequences, from *Request hook* to `request_invalid`, instead
  of none). FR-CTX0 passed on the fixture of `5fedb32` and failed, as it should, on a comment
  planted in `packages/core/test/acceptance/abort-hooks.test.ts` ("changed, and FR-CTX0 allows no
  reason"); FR-CTX28 passed on this record, written in T2 to T10.
