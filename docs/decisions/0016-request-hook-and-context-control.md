# ADR 0016 — Request hook and context control (M13)

- **Status:** Accepted (2026-12-03, by the agent under the delegation of 2026-12-03 for M12 to M14: independent review 1 "revise", all findings applied; delta review "approve with changes", D1 to D6 applied; no blocking finding remains). Proposed the same day; revised the same day after independent review 1 (verdict "revise": B1, B2, I1 to I7, M1 to M14, all applied). The maintainer then cut options B to F of the re-derived core estimate and set the M13 core cap to 115 lines with a tripwire at 108 (decisions, 3 Dec, "M13 core cap revised: 115 lines, tripwire 108"); section 1. The agent may approve it under the delegation of 2026-12-03 (M12 to M14), after an independent review with no blocking finding; the status line will then record that review. The core cap and tripwire (85 and 80, revised to 115 and 108), the new package and its target, and the placement of the todo and agent tools are the maintainer's (decisions, 3 Dec, "M13 core cost, placement and cache hints"); refusing a hidden tool is the agent's (decisions, 3 Dec, "M13: a tool hidden at a step is refused").
- **Decider:** the maintainer for the numbers of the contract (core cap, package targets) and the new package; the agent, under the delegation, for the design.
- **Sources:**
  - **Plan and earlier ADRs:**
    - the roadmap row M13 in `plan.md`, and the M13 specification;
    - [ADR 0002](0002-core-runtime-and-provider-contract.md): `ModelPort`, middleware decisions, untrusted content never in the system role (section 4);
    - [ADR 0003](0003-code-and-test-architecture.md): decisions in the pure `transition()`, the shell executes commands;
    - [ADR 0006](0006-protocols-and-elysia.md) section 10: only the agent's own `instructions` are system content;
    - [ADR 0008](0008-durable-runs.md): save points, idempotency keys `runId:step:index`, recovery;
    - [ADR 0009](0009-core-size-target.md): the 2,300-line target, caps and tripwires per milestone, the factor of 1.4 on core estimates, "never met by compressing code";
    - [ADR 0010](0010-mcp-client-and-otel.md): the returned ask and `carry`; `@lugos/otel` with content off by default; tool descriptions as a channel of untrusted content (line 95);
    - [ADR 0011](0011-open-responses-and-a2a.md): a remote agent's `INPUT_REQUIRED` as a returned ask, `messageId` derived from the idempotency key;
    - [ADR 0012](0012-open-model-boundary.md): provider data sent back unchanged, the `body` option and its reserved fields, the Messages API owner named (P3);
    - [ADR 0013](0013-one-point-zero.md): what the public API is and how changes are classed;
    - [ADR 0014](0014-evaluation-loop.md): judged material only in a user message; replays must be identical;
    - [ADR 0015](0015-prompts-and-model-resilience.md): `@lugos/models`, structural types shared by two packages with a type test (section 2), `ReportedUsage`, the seeded property test (section 11), the red-evidence record.
  - **The code at `5fedb32`:**
    - `packages/core/src/ports/middleware.ts:12-30` (`StepContext`, `Middleware`, declaration order);
    - `packages/core/src/domain/decision.ts:8` (`HookName`);
    - `packages/core/src/domain/model-call.ts:25-34` (`ModelRequest`: no system field, no request-level provider field), `:65-87` (`requestByteLength`);
    - `packages/core/src/domain/transition.ts:365-399` (`nextStep`, `nextCall`, `callModel`, the `model` checkpoint), `:446-470` (`charge`), `:505-535` (the reply is appended before its tool calls start), `:639-643` (`unknown_tool` checked against the agent's tools), `:729` (`settleTool`), `:884` (`fail` charges only a sent model call);
    - `packages/core/src/runtime/loop.ts:120-154` (`consult` and `abortable`), `:160-189` (`callModel` adds the run's signal), `:257-319` (`runTool`, returned asks);
    - `packages/core/src/runtime/agent.ts:34-48` (`AgentConfig`, `ids`), `:202-208` (hooks implemented, tool specs), `:231` (instructions as the only system message);
    - `packages/core/src/ports/tool.ts:8-20` (`ToolContext`), `packages/core/src/domain/tool-call.ts:28-73` (tool error codes, `toolError`, `toolElicitation`);
    - `packages/a2a/src/runtime/connect.ts:135-155` (a remote agent as a tool, rounds, carry);
    - `packages/otel/src/runtime/traced.ts:24-41` (`TraceOptions`, `content: 'none'` by default), `packages/otel/src/domain/spans.ts:116`, `:180`, `:199`, `:212` (the four content sites);
    - `packages/provider-http/src/mapping/messages-request.ts:15-27` (`MESSAGES_RESERVED` does not hold `cache_control`), `test/cassettes/live-m8/messages/cache/` (top-level `cache_control` sent, cache reads reported);
    - `dependency-graph.json` (`@lugos/tools` may import only `@lugos/core`), `scripts/lib/size.ts:20-35`.
  - **Standards and references, read on 2026-12-03:**
    - OpenTelemetry GenAI semantic conventions `v0.1.0` (commit `d0e74ba`), `docs/gen-ai/gen-ai-spans.md`, "Capturing instructions, inputs, and outputs": content not captured by default; an in-process hook may modify content, and the instrumentation records the values after the hook;
    - Messages API: prompt caching (<https://platform.claude.com/docs/en/build-with-claude/prompt-caching>: a top-level `cache_control` for automatic caching, at most four breakpoints), context editing (<https://platform.claude.com/docs/en/build-with-claude/context-editing>: the client keeps the full history), tool use (<https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls>: tool results immediately follow their tool use; untrusted content in tool results, never the system prompt), and its thinking documentation (a tool-use loop is one assistant turn; a thinking block is bound to the system prompt, tools and messages before it, and a change to them invalidates it; a client that writes its own summary removes the kept turns' thinking; the quotations and pages are in the private research, section 9);
    - Open Responses 2026-04-24, the vendored excerpt: `prompt_cache_key` (`maxLength: 64`), `tool_choice.allowed_tools`;
    - MCP 2025-11-25, client sampling: every tool use matched by a tool result;
    - established practice (product pages in the private notes): ephemeral request rewrites that leave the history whole; summarisation cut at safe points so that no call is separated from its result; per-step tool filtering, and the advice to keep the tool list stable for prompt caches; a planning tool that replaces the whole list and refuses parallel calls; subagents whose interrupts surface in the outer run.


## Context

M13 lets an application change what a model call sends without forking the loop: hide content before it leaves the process, keep long runs inside the context window, offer fewer tools, plan with a todo list, and delegate to a subagent. Nine facts from the code and the wire formats constrain the design.

1. **No hook can change the request.** The four hooks return decisions (`middleware.ts:21-30`). A `ModelPort` wrapper with the same `id` can rewrite the request today, but it sees no step, run or caller context, and nothing checks what it sends: a system message, a tool with no executor, a request over budget.
2. **The request is built in the pure core.** `nextCall(state)` builds it from `state.messages` and `state.tools`, computes the worst case from the transcript's bytes and writes the output allowance into `maxOutputTokens`; it returns nothing when the request does not fit the remaining budget (`transition.ts:376-389`, `budget.ts:20-24`). `callModel` then finishes with `budget`, or moves to `step + 1` and writes the `model` save point (`:392-399`). Recovery from that save point charges `nextCall(state)?.worstCase ?? state.worstCase` (`:275-279`), and `state.worstCase` is not serialized.
3. **"Untrusted content never in the system role" is structural, not checked.** The only producer of a system message is `agent.ts:231`; nothing at run time looks at system messages.
4. **A tool call is checked against the agent's tools, not against what the step offered** (`transition.ts:639-643`). A tool hidden at a step would still run if the model named it.
5. **Nothing a tool returns reaches the run's usage.** `state.usage` changes only in `charge()` (`:446-470`), from a model call's `finish`. `tool.result` events are emitted in call order by `flushResults` (`:789-794`) while outcomes settle in any order (`settleTool`, `:729`); a returned ask settles as an approval with no `tool.result` (`:732-737`); a durable run journals each outcome in its `settle` save point, and recovery from a `reply` save point settles journaled outcomes again (`gate()`, `:685-701`).
6. **A tool can already pause the run and resume with opaque state**: the returned ask `toolElicitation(elicitation, carry)` and `ctx.carry` (ADR 0010), which `@lugos/a2a` uses for a remote agent. A resume runs again only an *approved* ask; a denied one gets the core's denied result (`transition.ts:343-350`), and an `action` is accepted only on an elicitation request.
7. **Provider cache marks mostly pass today.** `body` may set a top-level `cache_control` (Messages API automatic caching) and `prompt_cache_key` (chat and Open Responses): no reserved list holds them. Breakpoints on single blocks have no place in `ModelRequest`.
8. **Reasoning records are bound to their prefix.** On the Messages API a tool-use loop, and so a whole lugos run after its first model call, is one assistant turn. A thinking block is bound to the system prompt, the tools and every message before it: changing any of them, or leaving out a block between two that are kept, makes it invalid, and the provider then refuses the request or uses stale reasoning. A client that writes its own summary removes the kept turns' thinking; leaving out all of it is allowed. The legacy manual thinking mode also requires the final assistant turn to start with a thinking block.
9. **Room.** At `5fedb32`: core 2,103 of 2,300; tools 232 of 500; otel 405 of 450 (tripwire 445); testing 1,448 of 1,480; provider-http 1,605 of 1,650.

## Decisions

### 1. Placement, sizes and the graph

| Piece | Package |
|---|---|
| `prepareModel` hook and its checks, `tool_not_offered`, usage reported by a tool | `@lugos/core` |
| Compaction, tool selection, request redaction | `@lugos/context` (new, the 15th) |
| `todoTool`, `agentTool` | `@lugos/tools` |
| `redact` trace option | `@lugos/otel` |
| Cache hints | none: documented `body` fields and usage tests |

**`@lugos/context`** depends on the core only. Compaction, selection and redaction are three middlewares over one hook, and none belongs in the existing packages: `@lugos/models` wraps model ports, not requests in a run, and would pass its 400-line target; `@lugos/tools` holds tools. Its graph entry:

```json
"@lugos/context": {
  "lugos": ["@lugos/core"],
  "external": [],
  "test": ["@lugos/testing"],
  "layers": ["domain", "runtime"],
  "pure": ["domain"],
  "ambient": ["runtime/hash.ts"]
}
```

`runtime/hash.ts` holds the SHA-256 digest of a compaction memo key (`crypto.subtle`, as `@lugos/models` and `@lugos/rag` do). The package reads no clock, no randomness, and starts no timer.

**`@lugos/tools` stays on the core only.** `agentTool` needs the `Agent`, `AgentEvent`, `IdGen`, `RunResult` and `ReportedUsage` types and the tool helpers, all exported by `@lugos/core`; `todoTool` needs nothing else. No graph edge is added.

**Core estimate.** Review 1 re-derived the first estimate (78 lines) line by line at 96 raw lines, about 134 after the factor of 1.4 of ADR 0009 (decision 3), past the cap of 85. The maintainer then cut five items (decisions, 3 Dec, "M13 core cap revised: 115 lines, tripwire 108"):

- **B.** No `lastInputTokens` in the hook context: a compaction trigger reads the request size or the caller's own count.
- **C.** The core checks only that the system messages are unchanged and that the tools are a subset of the agent's; a missing end tool or chosen tool, `toolChoice: 'required'` with no tool, a repeated tool or an unknown role are left to the provider, which refuses such a request with a provider error.
- **D.** Recovery computes the untransformed worst case without the fit test, instead of saving the sent one (§4).
- **E.** The offered tool names are not saved: after a recovery from a `reply` save point, every tool of the agent is accepted for that step (§5).
- **F.** The core does not charge usage reported by hooks: compaction hands the summarizer's usage to the caller (§7).

A subagent's usage stays charged to its parent's budget, and journaled. The estimate after the cuts, in non-test lines as `countCodeLines` counts them (types, the shell dispatch and run-state fields included):

| Part | Raw | Task |
|---|---|---|
| `prepareModel` on `Middleware` (formatted like `afterTool`) | 4 | T2 |
| `PrepareContext` (the run's signal) and `PreparedRequest` | 3 | T2 |
| Run-state field `prepares` | 1 | T2 |
| `prepare-model` command; `prepared` input | 4 | T2 |
| `transition` cases for those inputs | 2 | T2 |
| `callModel` split: the command when a middleware prepares; the budget checks that do not depend on the request kept before it (§3) | 6 | T2 |
| `prepared()`: system messages and their indexes unchanged | 3 | T2 |
| `prepared()`: tools deep-equal to the agent's specs | 2 | T2 |
| `prepared()`: `request_invalid` failure | 2 | T2 |
| `prepared()`: worst case and allowance of the sent request, `budget` finish | 5 | T2 |
| `prepared()`: offered names, `step + 1`, `model` save point | 3 | T2 |
| Shell: dispatch, the pipeline under `abortable`, the context, failure feeding | 10 | T2 |
| `defineAgent`: whether a middleware prepares, passed to the setup | 3 | T2 |
| Recovery: the untransformed worst case without the fit test | 2 | T2 |
| `tool_not_offered`: the code and the check in `startTools` | 3 | T3 |
| `ToolContext.reportUsage`, `ToolOutcome.usage` | 2 | T4 |
| Shell: the sum per tool call, attached to the outcome; `needsApproval` given no reporter | 5 | T4 |
| `settleTool`: charge and `usage` event | 4 | T4 |
| Recovery: a journaled outcome's usage charged when `gate()` settles it again | 2 | T4 |
| **Total** | **66** | |

With the factor of 1.4, **about 92 lines**: the core reaches about 2,195 of its 2,300 target. The delta review of review 1 found 1 to 3 raw lines missing from this table: the `offered` field on `RunState`, and `settleTool`'s charge on its two early-return branches (`approval` and `unknown`, `transition.ts:732-749`) through a `charge()` refactored to take a usage. That gives 67 to 69 raw lines, **94 to 97** after the factor, 11 to 14 under the 108 tripwire. M12's core came in at 1.25 times its estimate, which gives about 83.

**Targets and tripwires.** Passing a tripwire stops the work for a decision (ADR 0009: the target is revisited by an ADR, never met by compressing code). The core cap and tripwire are the maintainer's; the other new tripwires follow his M12 precedent, 90 % of each increase (ADR 0015 §1).

| Package | Today | Target | Estimate | Tripwire | When |
|---|---|---|---|---|---|
| core | 2,103 | 2,300; M13 cap **+115** (2,218) | +92 | **+108** (2,211) | at any time from T2 to T4 |
| context | — | **350** | 250 | **315** | once T5 and T6 are closed |
| tools | 232 | 500 | +165 | **473** (232 + 0.9 × 268) | once T8 and T9 are closed |
| otel | 405 | 450 | +12 | **445** (unchanged) | once T7 is closed |
| testing | 1,448 | 1,480 | 0 | **1,470** (unchanged) | — |
| provider-http | 1,605 | 1,650 | 0 | **1,640** (unchanged) | — |

### 2. The `prepareModel` hook

```ts
type PreparedRequest = Pick<ModelRequest, 'messages' | 'tools'>

type PrepareContext<Context = unknown> = StepContext<Context> & {
  readonly signal: AbortSignal // the run's signal
}

interface Middleware<Context = unknown> {
  // … the four hooks, unchanged
  prepareModel?(
    ctx: PrepareContext<Context>,
    request: PreparedRequest,
  ): PreparedRequest | Promise<PreparedRequest>
}
```

- **Where.** After `beforeModel` returned `proceed` (or `guide`, whose feedback is appended as a user message first), before the `model` save point and the model call. `maxSteps` and the budget checks that do not depend on the request are checked before (§3, check 3): the hook is not a step.
- **Purity.** When `defineAgent` finds a middleware that implements `prepareModel`, `callModel` returns a `prepare-model` command holding the planned `PreparedRequest` instead of moving to `model`. The shell runs the pipeline and feeds back a `prepared` input with the request, or the failure or abort of a hook as for the other hooks. `transition()` checks the request (§3) and only then moves to `step + 1`, status `model`, the `model` save point, `step.started` and `call-model`. Every branch stays in `transition()`; the shell only runs the hooks. Without such a middleware the path is today's, with no command added.
- **Order.** A pipeline in declaration order: each hook receives the previous one's output, the first receives the planned request. There is no short-circuit; a hook that wants to stop the model call uses `beforeModel`. The documentation says that redaction goes last, so that it covers what earlier hooks add, such as a summary.
- **Async and the signal.** A hook may return a promise: compaction and retrieval do I/O. Each is wrapped in `abortable`, as the other hooks are, and its context carries the run's `signal`, so that a summarizer or a retriever it calls stops with the run.
- **What may change: `messages` and `tools` only.** `toolChoice`, `responseFormat`, `maxOutputTokens`, `temperature` and `seed` stay the core's; the model stays the agent's (`run.started.model` is unchanged).
- **`HookName` does not gain `prepareModel`.** The hook makes no decision and emits no `decision` event; `defineAgent` records it apart from the four decision hooks.
- **Failures.** A hook that throws ends the run with `run.error` carrying its error, as a throwing hook does today. An abort during the pipeline ends the run `aborted`. In both cases the step counter has not moved and no model call is charged.
- **Usage spent inside a hook is not charged by the core** (a summarizer's model call, a retriever's embedding): the maintainer's cut F. The run's budget does not cover it unless the caller's own port enforces a limit; `compaction` hands the summarizer's usage to the caller (§7).

### 3. The core's checks on the prepared request

`prepared()` checks, purely, before anything is sent:

1. **System messages unchanged.** The system-role messages of the prepared request, with their indexes, are JSON-equal to those of the planned request. A hook cannot add, edit, remove or move one, nor turn another role into `system`.
2. **Tools are a subset of the agent's unedited specs.** Each tool of the prepared request deep-equals one of the agent's `ToolSpec`s. A hook may hide and reorder tools; it cannot invent one or rewrite a description, which ADR 0010 counts as a channel of untrusted content.
3. **The budget.** Before the pipeline, `callModel` keeps the checks that do not depend on the request: with `maxOutputTokens`, at least one output token remains; with `maxInputTokens`, the input tokens used so far are below it. When either fails, the run finishes `budget` and no hook runs, so a paid summarizer is never called for a model call that cannot happen. Only the check of the request's input bound moves after the pipeline, so that compaction can bring an over-long transcript back inside `maxInputTokens`: `prepared()` computes the worst case with `requestByteLength` of the prepared request and the output allowance, writes the allowance into `maxOutputTokens`, and finishes with `budget` when it does not fit, as `callModel` does today.

A failed check 1 or 2 ends the run with `run.error` coded **`request_invalid`**, naming the check, before `step.started` and with no model call charged. It is a programming error of the caller's middleware, reported as a value like `tool_call_missing`.

**Left to the provider, for size** (the maintainer's cut C): a request whose tools lack the end tool or the tool named by `toolChoice`, that has no tool under `toolChoice: 'required'`, that repeats a tool, or that holds a message with an unknown role. The provider refuses such a request and the run ends with its provider error, not `request_invalid`; `toolSelection` keeps the end tool and the chosen tool itself (§8). Message pairing (each tool call with its result) is not checked either; the compaction helper keeps it (§7).

Check 3 serialises the prepared request at each step, O(transcript), only when a middleware prepares.

### 4. A view, never stored

The prepared request is a per-call view:

- `state.messages`, the save points, the serialized run state, the conversation store and `RunResult` keep the untransformed transcript. Evals build cases from it (ADR 0014), recovery reads its pending batch from it (ADR 0008), and an audit (M14) needs it whole.
- **No event carries the prepared request**: events are streamed to clients and folded into results, and would carry the content a redaction removed or the tools a selection hid. `step.started` is emitted after the pipeline, so a `chat` span covers the model call only.
- **A resume or a recovery runs the pipeline again** for each later model call.
- **Recovery charges the untransformed worst case, without the fit test** (the maintainer's cut D). Today recovery from a `model` save point charges `nextCall(state)?.worstCase`, which is nothing when the untransformed request does not fit the budget, the very case compaction serves, since `state.worstCase` is zero after a restore (fact 2). When a middleware prepares, recovery instead computes the worst case of the untransformed request without the fit test: its input bound from `requestBytes`, and the remaining output allowance, or 0. It is charged `estimated`. It may exceed the budget, and the next step then stops with `budget`; it is conservative for hooks that shrink the request and too low for a hook that adds content. Nothing new is saved, and calling the hook from `recover` would make recovery effectful.
- **Determinism is the helpers' duty.** A deterministic hook gives the same request on replay. Compaction memoises its summaries (§7), so a replay or a resume in the same process rebuilds the same request and the provider's cached prefix stays stable.

### 5. A tool hidden at a step is refused: `tool_not_offered`

`prepared()` records the names of the tools the step offered. `startTools` answers a tool call whose name is one of the agent's tools but was not offered with an error result coded **`tool_not_offered`**, and never runs it; the model sees the error and the run goes on. A name that is not one of the agent's tools stays `unknown_tool`. Without a preparing middleware every tool is offered and nothing changes.

The offered names are kept in the run state but not serialized (the maintainer's cut E): after a recovery from a `reply` save point, every tool of the agent is accepted for the calls of that step (a resume needs nothing: its batch was checked before the interrupt). Selection is therefore not an authorization boundary across a recovery: a caller who narrows effects per tenant also denies those calls in `beforeTool`, and the README and guide say so. Every later step is checked again, since its request is prepared again. A filter that does not filter would be a hole wherever selection narrows effects per tenant, and models do name tools seen earlier in the transcript.

`ToolErrorCode` gains `tool_not_offered` (a union member: minor, ADR 0013).

### 6. Usage reported by a tool

- **The reporter.** `ToolContext` gains **`reportUsage?(usage: Partial<Usage>): void`** (amended after the M13 judgment, decisions 3 Dec, "M13 T12": `ReportedUsage` plus `estimated`, so that a child's estimated usage stays estimated). It is optional in the type so that code building a `ToolContext` by hand still compiles; the core supplies it to `execute` only. The context given to a `needsApproval` predicate has none, so only what `execute` reports counts. A report made after the outcome was fed back is ignored.
- **The charge.** The shell sums what one tool call reports and attaches the sum to the outcome it feeds back (`ToolOutcome.usage`). `settleTool` charges it as `charge()` charges a model call (non-negative integer counts kept, invalid ones dropped and the usage marked `estimated`; a missing count is zero, a tool's worst case, and keeps the usage exact; a report marked `estimated` stays so) and **emits the `usage` event when the outcome settles**: after the batch's `tool.call` events, before any `tool.result` flushed after that moment, and, for a returned ask, before the run's `interrupt` event. `state.usage` at the next save point (a `settle`, or the interrupt) includes it. The sum is charged whatever the outcome: a value, a tool error, a returned ask (the usage of the interrupted segment) or a throw.
- **The journal.** In a durable run, the `settle` save point journals the outcome with its `usage`, an optional field of the journal entry (an additive change of what a run store holds, recorded in `decisions.md` at approval). Recovery from the `reply` save point, whose `state.usage` excludes the tool's usage, settles the journaled outcome again through `gate()` and charges its usage then; recovery from a later save point finds it already in `state.usage`. The usage is therefore charged exactly once. Without journaling it, a recovery would lose it.
- **On an abort** the outcome is discarded (`loop.ts:231-232`), so its usage is lost; the README says so.
- **Not for hooks.** A hook has no reporter: usage spent inside the pipeline is the caller's to count (§2, §7).
- Every total derives from `usage` events, so the usage reaches `RunResult.usage`, `StepContext.usage`, the next model call's output allowance, `@lugos/otel`'s agent totals (a `usage` event outside a `chat` span adds to the agent span only) and AG-UI's `lugos.usage`. A `usage` event during the tool phase is new: each of these consumers is tested on it.
- The core computes no money and sets no child budget: a child is capped by its own budget, set by the caller.

### 7. Compaction (`@lugos/context`)

```ts
compaction({
  trigger, // (view: { messages, requestBytes, usage }) => boolean
  summarize, // (head: readonly Message[], ctx: PrepareContext) => Promise<{ text: string; usage?: ReportedUsage }>
  keepSteps, // the most recent steps kept verbatim, an integer ≥ 1
  chunkSteps, // the cut moves by whole chunks of this many steps, an integer ≥ 1
  memo, // { get(key): string | undefined | Promise<…>; set(key, text): unknown }: a Map fits
  namespace, // optional, part of the memo key
  onUsage, // optional: (usage: ReportedUsage, ctx: PrepareContext) => void
}): Middleware
```

- **A view, in the hook.** It rewrites only the prepared request (§4).
- **The trigger is the caller's.** lugos ships no threshold and no tokenizer. The trigger sees the planned request's messages and bytes (`requestByteLength`, an upper bound on tokens) and the run's usage; a caller's own counter goes in the predicate. The trigger is evaluated at each step on the untransformed view: when it returns false, that step is not compacted. Since the untransformed transcript only grows, a trigger on its size stays true once true; the README advises such a monotone trigger, because a trigger that flips changes the request prefix.
- **Steps and the cut.** In the planned messages, a *unit* is an assistant message with the messages that follow it up to the next assistant message, so a unit holds a tool call and every result that answers it. With `S` the number of units, the head holds the first `h = floor((S − keepSteps) / chunkSteps) × chunkSteps` units and every message between the system message and the first unit (the run's input when the run has no conversation history; with history, each history answer starts a unit, so only the first history question precedes the first unit, and the run's input falls in the last history unit). When `h ≤ 0` the request is unchanged. The cut therefore always falls just before an assistant message, never between a tool call and its result, and the tail keeps at least `keepSteps` units. The head moves only when `S` crosses a multiple of `chunkSteps`, so between two moves the head, its memo key and the provider's cached prefix stay the same.
- **The run's input is summarised with the head.** The README says so: a caller who needs the task verbatim asks its summarizer to keep it.
- **The summary goes in a user message**, `{ role: 'user', content: [{ type: 'text', text }] }`, placed where the head was: the request is `[system?, summary, …tail]`. It is derived from untrusted content and is untrusted; the core's check 1 refuses it anywhere else. lugos adds no wording of its own: the text is the summarizer's.
- **Provider data is removed from the tail.** After a cut, every provider-data part of the kept messages is removed from the prepared request, the last assistant message's included. A provider's reasoning record is bound to the messages it followed, which the cut replaced; sending it back would be refused or would feed the model stale reasoning (fact 8). Leaving all of it out is the documented way to keep a client-side summary valid. The cost is the reasoning of the kept steps, and the README says so. **Limit:** a provider mode that requires every continuation of a tool loop to start with a reasoning block (the Messages API's legacy manual thinking mode) refuses a compacted request; the README and the guide say not to combine the two.
- **Memoised.** The key is the SHA-256 of `[namespace, head]` as JSON. `memo` is required: its store, lifetime and scope (per agent, per tenant, remote) are the caller's, and a `Map` fits the type. Two compaction middlewares that share a memo need different namespaces, or one memo each; the README says so. `summarize` receives the hook context of the step (amended after the M13 judgment, decisions 3 Dec, "M13 T12"); since the key holds neither the run nor its context, a summarizer whose behaviour depends on the tenant needs one memo, or one namespace, per tenant, as the README says. A hit calls no summarizer and reports no usage. After a resume in another process a cold memo summarises again; the summary may differ, which costs a cache miss, not correctness.
- **The summarizer's usage goes to the caller, not to the run's budget.** When `summarize` returns `usage`, `compaction` passes it to `onUsage(usage, ctx)` before returning the request, with the hook context (run id, step, caller context) so the caller can attribute it. The core does not charge it: the run's budget, `RunResult.usage` and traces do not cover the summarizer unless the caller's summarizer port enforces its own limit (for example its own budget or a rate limiter of `@lugos/models`). The README and the guide say so. A memo hit reports nothing. This costs no core line. A summarizer that throws fails the run with its error; a caller who prefers to degrade catches inside `summarize`.
- **The summarizer is a caller function, not a lugos model call.** The caller puts the head in its own model call's user message (as ADR 0014's judge does) and redacts it there if needed (§9).
- `keepSteps` or `chunkSteps` not an integer ≥ 1, or a missing `memo`, `trigger` or `summarize`, throw `LugosConfigError`.
- Server-side compaction that returns a block to send back is not supported (non-goal); server-side context editing and `truncation` pass through `body` and are documented.

### 8. Tool selection (`@lugos/context`)

```ts
toolSelection({
  select, // (ctx: PrepareContext, tools: readonly ToolSpec[]) => readonly string[] | Promise<readonly string[]>
  always, // names always offered, optional
}): Middleware
```

- `select` returns the names to offer this step. Names it returns that are not in the request are ignored. The end tool, a tool named by `toolChoice` and the `always` names are kept whatever `select` returns. The agent's order is kept, so the tool list, which leads the cached prefix, changes as little as possible.
- **Retrieval is the caller's function.** A caller may rank tools with its own embedding port or with `@lugos/rag`'s retriever inside `select`; `@lugos/context` depends on neither.
- A hidden tool that the model calls is refused (§5).
- **What the README says.** Changing the tool list invalidates provider prompt caches from the tools onward, and on providers that bind reasoning records to their prefix it invalidates every reasoning record already in the transcript (fact 8); a selection made once and kept for the run avoids both. A request with no tool while its history holds tool calls is refused by some providers, so `select` returning nothing without an end tool or an `always` name is a caller's risk.

### 9. Redaction: one caller function for requests and spans

```ts
type RedactWhere = 'user' | 'assistant' | 'tool.arguments' | 'tool.result'
type Redact = (text: string, where: RedactWhere) => string
```

- **The function is the caller's and synchronous.** lugos ships no detector, pattern or mode: what counts as personal data or a secret depends on jurisdiction, language and domain, and no detector is complete. It is synchronous because the span fold of `@lugos/otel` is pure; a detector behind a network call is run by the caller before the run, or inside a `prepareModel` hook of its own.
- **The walk.** A string is redacted as one text. A JSON value is redacted leaf by leaf: each string leaf, never an object key, a number or a boolean.
- **In a request.** Each text of a user message (`'user'`), each text of an assistant message (`'assistant'`), each tool call's input, parsed then walked then re-serialized (`'tool.arguments'`; an input that is not JSON is redacted as one text), and each tool result's `output`, walked (`'tool.result'`).
- **What it never touches.** System messages (the caller's own instructions; check 1 would refuse a change anyway), provider data (reasoning records are sent back unchanged, ADR 0012), and tool specs.
- **`redaction(redact)`** in `@lugos/context` is a middleware whose `prepareModel` applies it to the prepared request. **`redactMessages(messages, redact)`** is the same walk as a pure function, for a summarizer's input.
- **`TraceOptions.redact?: Redact`** in `@lugos/otel` is applied at the four sites where content is recorded with `content: 'span'`: the run's input (`'user'`), each tool call's arguments (`'tool.arguments'`, the same parse and walk), each tool result of kind `value` (`'tool.result'`, walked) and the run's output (`'assistant'`: a string output as one text, a JSON output walked). This follows the conventions: content is recorded after the hook that may modify it. With `content: 'none'`, the default, the function is never called and nothing changes.
- **One shape in two packages.** `@lugos/otel` may not import `@lugos/context`, and a core type would spend core lines. Both packages declare the same structural type, and a type test assigns one caller function to both options, as ADR 0015 did for the prompt source.
- **Limits, in the READMEs.**
  - Redacting a request is not redacting storage: the transcript, the run store, the conversation store and the events streamed to clients keep the raw content (encrypting store wrappers are M14). Streamed model output toward a client is not redacted.
  - A summarizer receives raw content unless the caller redacts its input with `redactMessages`.
  - ~~`evaluationEvent(record, { content: 'event' })` records the judge's explanation, which may quote content, without `redact` (the otel README says so; adding the option there is a follow-up).~~ Amended on 2026-12-07 (M16 T6, [ADR 0020](0020-pin-window-and-follow-ups.md) §6): `evaluationEvent` takes the trace's `redact` and applies it to the explanation at `'assistant'`.
  - Redaction must apply identically from a run's first request: a redaction added, removed or changed mid-run changes earlier messages, which invalidates the provider's prompt cache and any reasoning record bound to them (fact 8).

### 10. The todo tool (`@lugos/tools`)

```ts
todoTool(options?: { name?: string; description?: string }): { tool: Tool; middleware: Middleware }
```

- **Opt-in.** Nothing adds it to an agent; the README says it helps long runs on models that do not plan on their own, and costs tokens on every update.
- **Input** `{ todos: [{ content: string, status: 'pending' | 'in_progress' | 'completed' }] }`, the whole list each time: each call replaces it. Content is non-empty. No rule on how many items are in progress: that is guidance, written in the description, not validation.
- **The list lives only in tool results.** The result is the validated list. The tool keeps no state, so the list survives an interrupt, a resume and a recovery with the transcript. It is never put in the system role.
- `effect: 'read'`, `idempotent: true`, no approval. The default name is `write_todos`, and the default description is the tool's own planning guidance; both are the caller's to replace.
- **Parallel calls are refused.** A tool cannot see the other calls of its batch, so `todoTool` also returns a middleware whose `beforeTool` denies every call to the todo tool when the step's reply (the last assistant message, already in `ctx.messages`) holds more than one: their order would be ambiguous. The model receives the denials and may call it once again.

### 11. Subagents as tools: `agentTool` (`@lugos/tools`)

```ts
agentTool<Context, ChildContext>({
  name, description, effect, // effect is required: the caller knows the child's tools
  child, // (ids: IdGen) => Agent<ChildContext>
  context?, // (ctx: ToolContext<Context>) => ChildContext; default: the parent's context
  output?, // (result: RunResult) => unknown; default: the child's output
  onEvent?, // (event: AgentEvent) => void: the child's events, for the caller
}): Tool<{ task: string }, Context>
```

- **A child run inside `execute`.** The input `{ task }` becomes the child's user input; the child starts with a fresh transcript and its own instructions, tools and budget.
- **Ids derived from the idempotency key.** `child` receives an `IdGen` that yields `<idempotencyKey>:<round>/<n>`, `round` counting the child's segments (carried in `carry`). The child's run id, and so its tools' idempotency keys, are the same when a durable parent runs the tool call again after a recovery. A caller whose factory ignores `ids` loses this, which the README says.
- **Cancellation.** The child runs with `signal: ctx.signal`, so aborting the parent aborts the child. The parent then discards the tool's outcome (`loop.ts:231-232`); the child's own end is visible through `onEvent` (its `run.finished` with `aborted`).
- **Outcomes.** A child that ends with `end` gives its output (or `output(result)`) as the tool's value, untrusted, in a tool message. `max_steps`, `budget` and `denied` give `toolError('tool_failed', …)` naming the stop reason; a `run.error` gives `tool_failed` with its code and message.
- **Usage.** Before returning or throwing, `execute` reports the child segment's `RunResult.usage` with `ctx.reportUsage`, whatever the outcome; an `onEvent` that throws aborts the child, whose usage is still reported, and the call fails with that error. A parent's budget therefore counts its children; a resumed segment reports its own usage, so nothing is counted twice.
- **Interrupts surface in the parent.** A child that ends `interrupted` gives a returned ask, `toolElicitation(elicitation, { round, state })`, with the child's serialized state as `carry` (server state, never sent to a client, ADR 0010). Its form depends on the child's pending requests:
  - **one elicitation and nothing else**: the parent asks its `message` and `requestedSchema`;
  - **approvals only**: one form with one boolean field per request id, each described by the request's reason and, when the request has a tool call, the tool's name and effect (a request raised by a model hook has no call and is described by its reason only);
  - **anything else** (two elicitations, or an elicitation with approvals): the tool returns `toolError('tool_failed', …)` naming the limit, and the child state is dropped; MCP's flat form schema cannot hold two questions.
- **Resume.** The core runs the call again only when the parent's ask is approved (fact 6):
  - approved, for approvals only: each field `true` becomes `{ answer: 'approved' }` and any other `{ answer: 'denied' }`, and the child resumes with `run(undefined, { resume: state, approvals })`;
  - approved, for one elicitation: the child's request is approved with the ask's `content`;
  - declined or cancelled: the parent's tool call gets the core's denied result, the call never runs again, and the child state is dropped: no child tool runs. An `action` is therefore never passed to a child approval request.
  This mirrors `@lugos/a2a`'s mapping of a remote `INPUT_REQUIRED`, so local and remote delegation look alike to the parent and its approval desk.
- **Depth and budget limits are the caller's options**: the child's own `budget` and `maxSteps`, and `context`, through which a caller can carry and check a depth counter. lugos sets no depth limit, since a recursion exists only when the caller wires one.
- **Events and traces.** The child's events stay off the parent's stream: a nested event in the run stream would need a new event variant in every consumer, and results derive from events. `onEvent` gives them to the caller. `tracedAgent(child, …)` traces the child, but the tool receives no OpenTelemetry context, so the child's spans nest under the parent's tool span only when the caller propagates a context it holds; the README says so.
- **Not idempotent.** `agentTool` never sets `idempotent`, so a durable parent journals the call, and an unknown outcome of a `write` or `external` agent tool asks a human (ADR 0008); a `read` one runs again at once.

### 12. Provider cache hints

- **Through `body`, documented and tested**, per the maintainer's decision: the Messages API top-level `cache_control: { type: 'ephemeral' }` (automatic caching, which moves the breakpoint to the last cacheable block) and `prompt_cache_key` on chat and Open Responses (at most 64 characters there). A per-tenant key uses a per-run model built with its own `body`, which keeps the agent model's id.
- **Usage tests** in `@lugos/provider-http` show each: the recorded session `live-m8/messages/cache` replayed with the top-level mark, asserting the field sent and `cachedInputTokens` read; hand-written chat and Open Responses cassettes asserting `prompt_cache_key` sent. No source line changes.
- The README and guide say what invalidates a cached prefix: compaction and per-step tool selection change it, so a caller compacts in chunks and keeps a stable tool list first.
- **Per-message breakpoints are deferred** to a follow-up ticket: a vendor-neutral mark on a message, set by a `prepareModel` hook and mapped by the Messages adapter, needs a core type and provider-http lines that M13's envelope does not hold.

### 13. Tests

- **Property test of the system role, with no new dependency.** A seeded loop (`seededRandom` from `@lugos/testing`) generates runs whose user input, tool results and history carry unique markers, and whose `prepareModel` composes allowed operations (identity, dropping or reordering non-system messages, inserting a user message, hiding tools) and forbidden ones (adding a system message, appending a marker to the system text, turning a message into `system`, moving or removing the system message). Every request the model receives has the planned system messages at their indexes and no marker in them; every case with a forbidden operation ends with `request_invalid` before its model call.
- **Property test of compaction's cut**, on the same seeded loop: no tool call is separated from its result, in either direction; the tail holds no provider data; the last assistant message equals the transcript's without its provider data; the summary is in a user message.
- **A compacted thinking transcript through the Messages adapter.** A test in `examples/` (where every package may be imported) compacts a Messages-format transcript whose assistant messages carry thinking blocks, sends it through the Messages model over a cassette written by the test's own fixture code, or by a generator script, never edited by hand (`examples/AGENTS.md`), and asserts the request body: the first message is the user summary, no thinking block follows it, and each `tool_use` is followed by its `tool_result`. It checks the adapter's mapping offline, not that the provider accepts the request: that acceptance rests on the provider's documentation cited in the sources, and the guide's limits say so.
- **Purity.** One test feeds `transition()` the same state and `prepared` input twice and gets deep-equal results, and the `prepare-model` command is a value the shell executes; `check-deps` keeps the core's `domain` layer pure.
- **Red evidence.** Each capability's first test is observed failing at `5fedb32` and recorded in `docs/context/usage/m13-red-evidence.md`, checked by `scripts/test/m13-evidence.test.ts`, as M12 did.
- **Counts.** A new package changes every count and list of packages, as ADR 0015 §11 lists, from 14 to 15 (and the entry-point count of `scripts/test/aliases.test.ts` by one); FR-GD1 (M9) and its deliverable D-2 are amended from 14 to 15 guides. These follow this ADR; they are not gates edited to turn green.

## Alternatives rejected

- **A rewrite that persists** (the hook replaces `state.messages`). It saves repeated summaries but destroys the source of truth: recovery's pending batch, evals cases and audit read the transcript.
- **Model port wrappers only, no core hook.** They see no step, run or caller context, and nothing checks what they send: no system-role check, no budget on the sent request, no refusal of hidden tools.
- **Letting the hook change `toolChoice`, the format, sampling or the model.** Each would need its own check; the model is fixed per run by design, and `@lugos/models` already routes model calls.
- **A hook that may rewrite tool descriptions.** A third channel of untrusted content (ADR 0010).
- **`prepareModel` as a `HookName`.** `decision.hook` and AG-UI's mapping would gain a member that never carries a decision.
- **Charging hook-reported usage in the core, saving the sent worst case, saving the offered names, `lastInputTokens`, and the end-tool, chosen-tool, `required`, repeat and role checks.** Each was designed and priced in review 1; the maintainer cut them for size (§1). Their limits are documented where they apply.
- **Skipping every budget check before the hook.** A paid summarizer would run for a model call that cannot happen (review 1, I7).
- **Calling the hook during recovery** to compute the exact worst case. Recovery would become effectful.
- **Hidden tools allowed to run** ("selection is an optimisation, use `beforeTool` to forbid"). Least surprise and least authority win (decisions, 3 Dec).
- **A branded `withUsage(value, usage)` return value** instead of `reportUsage`. Usage reported before a throw would be lost, and a value, an error and an ask would each need wrapping.
- **Tool usage left out of the journal.** A recovery would lose it, and the parent's budget would undercount.
- **Keeping provider data in a compacted tail.** The provider would refuse the request or use reasoning about messages it no longer sees.
- **Restricting cuts to before an assistant message that starts with provider data.** Within one run every continuation of the tool loop is part of the same provider turn, so such a cut point rarely exists, and the reasoning it keeps is invalid after the cut anyway.
- **Nested child events in the parent's stream.** A new event variant for every consumer, and a second source for results.
- **A faithful child approval** (the parent desk showing the child's tool call and effect as an `ApprovalRequest`). It needs core lines for a fidelity the form already gives.
- **A built-in detector, threshold, tokenizer, summary prompt or depth limit.** Policies, and some would read the environment or call a model.
- **An asynchronous `redact`.** The span fold is pure and synchronous; one function could not serve both.
- **A `Redact` type in the core.** Core lines for a type two packages can share structurally, kept in step by a type test.
- **Tool selection in `@lugos/rag`.** Selection does not need embeddings; a caller who wants retrieval writes it in `select`.
- **Compaction and redaction in `@lugos/models`.** It would pass its target, and wrapping a port cannot see the run.
- **Per-message cache breakpoints in M13.** Deferred, with a ticket (§12).
- **A property-testing library.** A seeded loop gives the same evidence with no new licence.

## Consequences

- `dependency-graph.json` gains the `@lugos/context` entry of §1; `scripts/lib/size.ts` gains `context: 350`, and `scripts/test/size.test.ts` follows.
- New package files: `package.json` (exports, `files` with both licence files), `README.md`, `LICENSE`, `LICENSE.fr`, `tsconfig*.json`, `api/context.d.ts`, its SBOM, `test/usage/` and `docs/guides/context.md` with the five sections. The package joins the fixed version group.
- API snapshots grow: `api/core.d.ts` (`prepareModel`, `PrepareContext`, `PreparedRequest`, `ToolContext.reportUsage`, `tool_not_offered`), `api/context.d.ts`, `api/tools.d.ts` (`todoTool`, `agentTool`), `api/otel.d.ts` (`redact`). All are additions: minor changesets (ADR 0013). The run error code `request_invalid` is new behaviour of a new hook, minor.
- The journal entry gains an optional `usage`; the serialized run state is unchanged and stays version 1. This is an additive change of what a run store holds; `decisions.md` records it when this ADR is approved.
- `design.md` gains the context row and the hook in the event model; `docs/standards.md` gains the redaction hook in the OpenTelemetry row and the cache fields in the Messages API, Chat Completions and Open Responses rows; `docs/context/wire-formats.md` lists the cache fields as `body` usage.
- The glossary gains *request hook* (`prepareModel`), *prepared request*, *offered tools*, *usage report*, *compaction*, *summary*, *memo*, *tool selection*, *redaction*, *todo list* (todo tool), *subagent* (agent tool) and *cache hint*, and a row for the run error code `request_invalid` (as `tool_call_missing` has one); the *Hook* row names `prepareModel` as a hook that makes no decision; the *Tool error* row gains `tool_not_offered`.
- The READMEs of core, context, tools, otel and provider-http document their additions and the limits: a view, not storage; usage lost on an abort; prompt cache and reasoning-record invalidation by compaction, selection and mid-run redaction; the legacy thinking mode that refuses compaction; a summarizer's raw input; evaluation events without redaction; ids a child factory must use; child spans not nested without a propagated context.
- A follow-up ticket records per-message cache breakpoints; others record `redact` for evaluation events, an `allowed_tools` tool choice and `gen_ai.conversation.compacted`.

## Amendment of 2026-12-03: the tools target rises to 600 lines

The tools tripwire was passed: once T8 and T9 were done, `@lugos/tools` stood at 497 non-test lines against 473 (decisions, 3 Dec, "M13 T9"). `todoTool` added 93 lines and `agentTool` 172, 265 in all against the 165 estimated; the child-run rules (child ids, the carry, the interrupt mapping) took most of the difference. The maintainer chose

- The tools target rises from 500 to **600** non-test lines (`scripts/lib/size.ts`).
- The tools tripwire becomes **570** lines. Passing it stops the work again for a new decision.

No code was compressed to fit, as ADR 0009 requires. The core and the other targets are unchanged.
