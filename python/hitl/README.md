# lugos-hitl (Python)

> **Status: pre-alpha.** Milestone M15, wave 2. The Python implementation of [`@lugos/hitl`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/hitl/README.md); its memory stores are managed stores (tenants, `delete`, `prune`, `list`).

**Usage tests:** [python/hitl/tests/usage/](https://github.com/belenos-org/lugos/tree/main/python/hitl/tests/usage), one complete offline program per task (record approval requests, answer them, approve a tool call later, let requests expire, list a reviewer's queue, survive a process restart, ask the user a question, check a form and its answer, recover a run after a crash, report a run as a task).

## Purpose

Approval requests of interrupted runs, kept in an approval store so that a human can answer them later, possibly after a process restart, and the run resumes exactly once.

- **Records.** `record` stores each request of a run's `interrupt` events as `pending`, with the tool's `effect`, the request's reason as `request_reason`, its assignees, and `created_at` and `expires_at` from the clock.
- **Answers.** A request moves from `pending` to exactly one terminal status: `approved`, `edited`, `denied` or `expired`. Repeating the same answer returns the same record; a different answer is a `conflict`.
- **Expiry needs no timer.** A pending request whose `expires_at` is reached reads as `expired`, and resumes as denied with the reason `expired`.
- **Resuming happens once.** `resume_options` claims the run through the store's compare-and-set.
- **Questions to the user.** `ask_tool()` lets the model ask a question with an MCP form; the answer is checked against the form and bound to the user who was asked.
- **Durable runs.** With `runs`, the desk keeps each run's record in a `RunStore` under a lease; the next `resume_options` after the lease expired recovers a run whose process died.

Storage is the caller's adapter: any `ApprovalStore` that passes `approval_store_contract` from `lugos.testing`, and any `RunStore` that passes `run_store_contract`.

## Install

```sh
pip install lugos-hitl lugos-core
```

It needs Python 3.11 or later and depends on `lugos-core` only. It starts no timer and makes no network call.

## Example

```python runnable
import asyncio

from lugos.core import (
    Approved,
    Budget,
    FinishPart,
    FinishReason,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.hitl import (
    AnswerInput,
    RecordOptions,
    ResumeReady,
    create_approvals,
    memory_approval_store,
)
from lugos.testing import fake_model, fixed_clock


def refund(_input: object, _ctx: ToolContext) -> str:
    return "Refunded."


# A scripted model, so that the example runs offline.
model = fake_model(
    [
        [
            ToolCall(call_id="c1", name="refund", input='{"order":"A-1"}'),
            FinishPart(finish_reason=FinishReason(unified="tool-calls")),
        ],
        [
            TextDeltaPart(delta="The order is refunded."),
            FinishPart(finish_reason=FinishReason(unified="stop")),
        ],
    ]
)
agent = define_agent(
    name="support",
    model=model,
    budget=Budget(max_steps=4),
    tools=[
        Tool[object](
            name="refund",
            description="Refunds an order.",
            input_schema={"type": "object"},
            effect="write",
            needs_approval=True,
            execute=refund,
        )
    ],
)


async def main() -> None:
    desk = create_approvals(store=memory_approval_store(), clock=fixed_clock(1_000))
    events = [event async for event in agent.run("Refund order A-1.")]
    [write] = await desk.record(events, RecordOptions(assignees=["ana"], ttl_ms=86_400_000))

    await desk.answer(write.record.request_id, AnswerInput(actor="ana", answer=Approved()))
    ready = await desk.resume_options(write.record.run_id)
    assert isinstance(ready, ResumeReady)
    result = await agent.run(resume=ready.resume, approvals=ready.approvals).result
    print(result.output)


asyncio.run(main())
```

## API surface

Everything public is listed in `lugos.hitl.__all__`; the snapshot is [python/api/hitl.pyi](https://github.com/belenos-org/lugos/blob/main/python/api/hitl.pyi).

- `create_approvals(*, store, clock, runs=None)` returns an `ApprovalDesk`: `record(events, options)`, `get(request_id)`, `answer(request_id, input)`, `resume_options(run_id, *, agent=None)`, `release(run_id, version)`, `run_agent(run_id)`, `queue(assignee)`, and `durable_run()` on a desk created with `runs` (`DurableRuns(store, ids, lease_ms)`). `RecordOptions`, `AnswerInput` and `AnswerOutcome` are its data; `resume_options` gives `ResumeReady`, `ResumePending`, `ResumeUnavailable`, `ResumeUnrecorded` or `ResumeEnded` (a `ResumeReadiness`).
- `ask_tool(*, name="ask", description=...)`: a `read` tool whose input is an MCP form request; `parse_elicitation(params)` and `check_elicitation(requested_schema, content)` check a form and an answer.
- `memory_approval_store(clock=None)` (`MemoryApprovalStore`, with `to_json()` and `MemoryApprovalStore.from_json(value, clock=None)`) and `memory_run_store(clock=None)` (`MemoryRunStore`): in-memory stores for tests and single-process applications. They are managed stores (`ManagedApprovalStoreShape`, `ManagedRunStoreShape`): every method takes a keyword `scope` (`ScopeShape`: a tenant, a partition of its own, and `LabelsShape` labels), each write stamps `updated_at` with the clock, and `delete`, `prune` (`PruneQueryShape`) and `list` (`ListQueryShape`, a `PageShape` of `SummaryShape`s behind an opaque cursor) are their lifecycle (`LifecycleShape`).
- Generic slots (ADR 0021, section 5): `memory_run_store(clock=None, *, opaque=True)` and `memory_approval_store(clock=None, *, opaque=True)` hold any JSON in their state and ask slots, typed with the generic shapes `ManagedRunStoreOf` and `ManagedApprovalStoreOf` (`ManagedRunStoreOf[JsonValue]`, `ManagedApprovalStoreOf[JsonValue, JsonValue]`), where an encrypting wrapper keeps sealed values. They are the generic protocols `ManagedRunStoreBase` and `ManagedApprovalStoreBase` over the records `RunRecordOf`, `RunWriteOf`, `StoredRunOf`, `RunClaimOf`, `ApprovalRecordOf` and `ApprovalWriteOf`, and the memory stores share the bases `MemoryRunStoreOf` and `MemoryApprovalStoreOf`.
- `run_status(record, now)`, `mcp_task_status(status)`, `a2a_task_state(status)`: a run's status (`Unfinished`, `Finished` or `Failed`, a `RunStatus`) and its task values (`McpTaskStatus`, `A2aTaskState`); `run_status_to_json` and `run_status_from_json` its JSON form. `FinishedStopReason` is the stop reason of a finished run.

### Run status and task statuses

| Run status | MCP `TaskStatus` | A2A `TaskState` |
|---|---|---|
| `running`, `stranded` | `working` | `TASK_STATE_WORKING` |
| `interrupted` | `input_required` | `TASK_STATE_INPUT_REQUIRED` |
| `finished: end` | `completed` | `TASK_STATE_COMPLETED` |
| `finished: max_steps` or `budget` | `completed` | `TASK_STATE_FAILED` |
| `finished: denied` | `completed` | `TASK_STATE_REJECTED` |
| `finished: aborted` | `cancelled` | `TASK_STATE_CANCELED` |
| `failed` (a `run.error`) | `completed` | `TASK_STATE_FAILED` |

### Durable runs

`durable_run()` gives the `SavePort` of one new run, to pass as `durable` to `agent.run`; its first save creates the run's record under a new lease, and every later save renews it. Once the lease has expired, `resume_options` acquires the run under a new lease and gives its port in `ResumeReady.durable`. A `write` or `external` tool call whose outcome is unknown becomes an approval request that keeps `outcome_unknown`: it runs again, with the same idempotency key and input, only once a human approves it. That input is the edited one when a human edited it, and the question shows it. **Finish the upgrade before a person approves such a retry**: a process on an earlier version, given a state saved by this one, shows the edited input and still runs the original. A run whose requests have no record yet reads `ResumeUnrecorded`, with the interrupt events to `record`; an ended run reads `ResumeEnded`.

## Non-goals

- No timer, no default store, no network call of its own and no telemetry.
- No policy: who may approve, how long a request stays open and what to do with an expired one are the application's.

## Licence

CeCILL-C, as the rest of lugos ([LICENSE](https://github.com/belenos-org/lugos/blob/main/python/hitl/LICENSE), [LICENSE.fr](https://github.com/belenos-org/lugos/blob/main/python/hitl/LICENSE.fr)).
