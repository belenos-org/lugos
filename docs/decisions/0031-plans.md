# ADR 0031 — Plans: an agent that plans its tasks, and an engine that follows the graph

- **Status:** accepted (2026-12-12, by the maintainer: P-Q1 to P-Q4 as recommended in section 8). Proposed the same day by the agent, at his request: "an agent must plan these tasks and follow them, so the execution engine must follow the graph of execution nodes" (translated from French). Nothing here is built, and rules 4 to 7 are not measured yet. Code starts after the stores and an approved specification.
- **Amends:** the decision of 30 November, 11:05, which dropped `workflow` (replaced by the run store) and `multi-agent` (no need of the first consumer). The need now exists, and the run store is what plans stand on. Line 30 of `docs/context/plan.md` is amended with it.
- **Depends on:** [ADR 0030](0030-persistent-stores.md). A plan that cannot survive a restart is of little use.

## Context

lugos has two pieces of this today, and neither is enough:

- `todoTool` lets a model write a task list. **Nothing executes it:** the list is text that the model rereads, and the model may forget it.
- `agentTool` runs another agent inside one tool call. The parent chooses the next one at each step, by a model call. After a crash inside a child, the parent sees one unknown outcome, not which part of the work was done.

What is missing is in between: a plan that is data, checked before it runs, followed by code and not by the model's memory.

## 1. What other projects do

Read on 2026-12-12 at the commits of ADR 0030; not measured for this ADR.

| Project | Who writes the graph | What follows it |
|---|---|---|
| LangGraph | The developer, in code | The engine: nodes whose inputs changed ([code](https://github.com/langchain-ai/langgraph/blob/288f4046d72b2af31b1c5a9b3b8f5ce6a97ed0db/libs/langgraph/langgraph/pregel/_algo.py#L608)) |
| Mastra | The developer, with `then`, `parallel`, `branch`, `foreach` ([code](https://github.com/mastra-ai/mastra/blob/ad04404ffd0ba9db63c76177d3ec53fc7d9ab422/packages/core/src/workflows/workflow.ts#L3020)) | The engine |
| Strands | The developer: agents as nodes, with edges; cycles allowed ([code](https://github.com/strands-agents/harness-sdk/blob/2f6891528aec8376475ad3a1a7eed9cc0dacb97e/strands-py/src/strands/multiagent/graph.py#L1-L15)) | The engine |
| CrewAI | A crew: the developer lists the tasks. An agent with `planning_config`: **a model** writes steps and their dependencies ([code](https://github.com/crewAIInc/crewAI/blob/a3bed5bab0c9905644b5e0bd63b1ab06cf0bb150/lib/crewai/src/crewai/utilities/planning_types.py#L14-L25)) | The engine: ready steps run, several at once ([code](https://github.com/crewAIInc/crewAI/blob/a3bed5bab0c9905644b5e0bd63b1ab06cf0bb150/lib/crewai/src/crewai/agents/agent_executor.py#L1471-L1506)); a new plan replaces only the pending ones |

In LangGraph, Mastra workflows and Strands graphs, the structure comes from the developer. CrewAI also lets a model write it, inside one agent. So a model-written graph is not new. What this ADR adds is that **each task is a durable run, with its own lease, journal and approvals**.

## 2. Decision proposed

**A plan is a graph of tasks, as data. Each task is a durable run. The engine stores only the graph.**

```ts
type PlanTask = { id: string; agent: string; goal: string; after: string[] }   // `after`: the tasks it waits for
```

1. **Two authors, one format.** A model writes the plan through a tool, `planTool`; or the application writes it in code. The engine does not know the difference.
2. **The plan is checked before anything runs:** known agents only, unique ids, no missing task, no circle, at most 20 tasks by default. An invalid plan goes back to the model as a tool error.
3. **A human can approve the plan.** `planTool` is a tool: `needsApproval` already does it, edits included. Approving a plan does not approve its tools: each still asks.
4. **The rule of the engine is one pure function:** a task starts as soon as every task it waits for is done, not at the end of a round. Independent tasks run together, up to a limit the application sets. An error in one task does not stop the others.
5. **The result of a task is read from its run, never copied.** The run id is `<plan>/<task>`, so there is no second result to keep equal after a crash. The plan records one more thing: which tasks have **started**. Each first start is a compare-and-set on the plan, so a start and a change of the plan cannot both win. After a crash in between, the task is marked but has no run: the engine starts it. No lease for the plan is needed.
6. **A run that ended is not always a task that succeeded.** An agent whose tool failed, or whose request a human denied, still ends normally and explains itself. So a task ends with a status, `done` or `failed`, given with its answer; the application can decide it instead, with a function. Only `done` opens the next tasks.
7. **An id is used once.** Creating a plan whose id exists is refused, and an output is used only if it comes from the same task definition.
8. **The results of earlier tasks reach the next one as untrusted data,** in the `user` part, never as instructions.

### Resuming

| At restart, the task's run is | The engine |
|---|---|
| Absent | Starts it if its turn has come |
| Finished, status `done` | Uses its output. It never runs again |
| Interrupted | Waits for the human. Branches that do not depend on it go on |
| Held by another process | Leaves it |
| Stranded after a crash | Takes it over: the journal, the keys and the question about an unknown outcome apply as in any run ([ADR 0008](0008-durable-runs.md)) |
| Finished, status `failed`, or stopped by an error or a budget | Blocks the tasks that wait for it; the others finish. It never runs again by itself: a new version of the plan can replace it |

When nothing can advance, the engine returns what it waits for: which approval, which lease and until when, or which failed task.

### Changing the plan

A long plan meets surprises. The planner can propose a new version: **tasks that have started keep their place; the others can be changed, added or removed.** Each version is stored with a compare-and-set and can need an approval. This replaces conditions and loops in the first version: the graph has no circle, so it always ends.

## 3. What was measured

A throwaway engine of 60 lines on the stores of ADR 0030, with a fake model that writes the plan: *a*, then *b* and *c* together, then *d*. Each task has one outside effect; *c* needs an approval.

| Store | Plans followed under crashes: killed at least once, kills | Wrong plans | Plans followed by three processes at once | Wrong plans |
|---|---|---|---|---|
| JSON files | 83 of 100, 205 | 0 | 50 | 0 |
| SQLite | 83 of 100, 182 | 0 | 50 | 0 |
| PostgreSQL | 81 of 100, 193 | 0 | 50 | 0 |

*Wrong* means: an effect missing or done twice, an order not respected, a task started without the results it needs, or a plan not finished. Without a crash, *b* was done while *c* was waiting for its human.

**What the independent review found in this prototype** (2026-12-12, "revise"; rules 4 to 7 above are the corrections, **not built or measured yet**): an engine that held an old version still ran a task removed from the plan; tasks started in rounds, so one waited 800 ms for an unrelated one; after a failed tool or a denied request, the next task started anyway; a reused plan id returned the old outputs. The review replayed 34 plans with no wrong one.

**Not measured:** a task that fails, a changed plan, a budget for the whole plan, a plan of more than four tasks, a real model. The simulated human looks at the outside service before answering about an unknown outcome, with the limits ADR 0030 §2 gives. The thresholds were not written down before this measurement, unlike those of ADR 0030: the specification fixes them.

## 4. Limits of the approach

- **A plan is as good as the model that writes it.** The engine guarantees that the plan is followed, not that it is right. An evaluation of plans with a real model costs money and needs the maintainer's yes.
- **The engine holds no timer and no queue.** The application calls it again after an answer, at a restart or from its scheduler. It stays a library.
- **Cost.** Four tasks are at least four runs. For short work, one agent with its tools is cheaper: the guide says so first.

## 5. Placement

A new package, `@lugos/plan`, over the core, `@lugos/hitl` and the store port of ADR 0030. The core does not change. `todoTool` stays for a model that only needs a reminder; the guide says which one to take.

## 6. Rejected options

| Option | Why not |
|---|---|
| Make the core's step loop a general graph engine | Every agent would pay for it, and the state machine already gives one run its guarantees. A layer above reuses them |
| Let the model follow its own list | That is `todoTool`: nothing checks that a task was done, or done once |
| A status stored for each task in the plan | Two truths, the plan's and the run's, that a crash can separate |
| Conditions and loops in the first version | A new version of the plan covers both, under the same checks. They can come later if a measured case needs them |
| A workflow service | ADR 0030 §8 |

## 7. Tasks, if accepted

| Task | Result |
|---|---|
| P1 | A prototype of rules 4 to 7 under the crash and race tests of section 3, with a failed task, a denied request and a changed plan; thresholds written first. Then the plan format, the checks and the pure rule, tested with generated graphs |
| P2 | The engine: parallel limit, resume table of section 2, failures, abort, a token budget for the whole plan |
| P3 | `planTool`, approval of a plan, new versions |
| P4 | Events of a plan, its place in OpenTelemetry traces and in the AG-UI stream |
| P5 | Python and Rust |
| P6 | Guide, offline example, then an independent judgment that replays crashes and races |

## 8. Questions for the maintainer

He answered yes to the four recommendations on 2026-12-12.

| # | Question | Recommendation |
|---|---|---|
| P-Q1 | Is planning a part of lugos, which reopens the decision of 30 November? | Yes, as a package above the core |
| P-Q2 | Who writes the plan? | Both: the model through a tool, or the application |
| P-Q3 | Conditions and loops in the first version? | No: a new version of the plan replaces them |
| P-Q4 | When? | After the stores, in its own milestone: plans stand on them |
