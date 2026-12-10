# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/elysia/test/usage/recover-a-durable-run.test.ts
"""Task: serve durable runs, so that a run whose process dies while it runs an approved tool can
be recovered by sending the same resume again.

The desk is created with `runs` (`DurableRuns`), `start` makes a new run durable with
`desk.durable_run()`, and `agui_router` resumes it from the run store under a lease. The README
describes durable runs: https://github.com/belenos-org/lugos/tree/main/python/ag-ui/README.md
Here a tool call that never settles stands for a process that died in the middle of it: its
lease is never renewed, and the clock is moved past it.
"""

import asyncio
import contextlib
import json
from collections.abc import AsyncIterator, Sequence

from lugos.ag_ui import AguiApprovals, AguiAssignContext, AguiStart, AguiStartContext, agui_router
from lugos.core import (
    AbortController,
    ApprovalAnswer,
    ApprovalRecord,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    Interrupted,
    JsonValue,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.hitl import (
    DurableRuns,
    RecordOptions,
    create_approvals,
    memory_approval_store,
    memory_run_store,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, sequential_ids

LEASE_MS = 60_000


class Clock:
    """The server's clock, which the test moves."""

    def __init__(self, now: int) -> None:
        """Start at `now`."""
        self.time = now

    def now(self) -> int:
        """Return the time the test set."""
        return self.time


async def nothing() -> AsyncIterator[bytes]:
    """Stream an empty body."""
    for chunk in ():
        yield chunk


async def read_text(response: HttpResponse) -> str:
    """Read the whole body as text."""
    return b"".join([chunk async for chunk in response.body]).decode()


async def outcome_of(response: HttpResponse) -> JsonValue:
    """Return the `outcome` of the last frame of an AG-UI stream."""
    frames = [frame for frame in (await read_text(response)).split("\n\n") if frame != ""]
    last: JsonValue = json.loads(frames[-1][len("data: ") :])
    return last.get("outcome") if isinstance(last, dict) else None


def shaped(actual: JsonValue, like: JsonValue) -> JsonValue:
    """Return `actual` cut to the keys of `like`, so that equality reads as `toMatchObject`."""
    if isinstance(actual, dict) and isinstance(like, dict):
        return {key: shaped(actual[key], like[key]) for key in like if key in actual}
    if isinstance(actual, list) and isinstance(like, list) and len(actual) == len(like):
        return [shaped(value, pattern) for value, pattern in zip(actual, like, strict=True)]
    return actual


def first_interrupt_id(outcome: JsonValue) -> str:
    """Return the id of the first interrupt an outcome lists, or ''."""
    interrupts = outcome.get("interrupts") if isinstance(outcome, dict) else None
    first = interrupts[0] if isinstance(interrupts, list) and interrupts else None
    return str(first["id"]) if isinstance(first, dict) else ""


class RecoverADurableRunTest(OfflineAsyncTestCase):
    """Recovering a durable run."""

    async def test_recover(self) -> None:
        """given a durable desk and an approved publish whose process dies mid-call, when the
        editor resends the resume before the lease expires, after it, again, with an edit, then
        approved, then after the end, then 409, an outcome_unknown interrupt with its key twice,
        400, a rerun under that key, and 409
        """
        clock = Clock(7_258_118_400_000)  # 2200-01-01T00:00:00Z
        desk = create_approvals(
            store=memory_approval_store(),
            clock=clock,
            # Your database adapters in production; lease owners must be unique across processes.
            runs=DurableRuns(
                store=memory_run_store(), ids=sequential_ids("owner-"), lease_ms=LEASE_MS
            ),
        )

        # The first execution of `publish` never settles: the process "dies" inside it.
        keys: list[str] = []
        begun = asyncio.Event()

        async def execute(_input: JsonValue, ctx: ToolContext) -> JsonValue:
            keys.append(ctx.idempotency_key)  # the key a real tool passes to the service it calls
            if len(keys) == 1:
                begun.set()
                await asyncio.Event().wait()
            return "published"

        publish: Tool[JsonValue] = Tool(
            name="publish",
            description="Publish an article.",
            input_schema={"type": "object"},
            effect="write",
            needs_approval=True,
            execute=execute,
        )
        # One scripted model for the whole run, across its executions: it asks to publish, then,
        # once publish has run, answers.
        writer = define_agent(
            name="writer",
            model=fake_model(
                [
                    [
                        ToolCall(call_id="call-1", name="publish", input='{"slug":"harbour"}'),
                        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                    ],
                    [
                        TextDeltaPart(delta="Published."),
                        FinishPart(finish_reason=FinishReason(unified="stop")),
                    ],
                ]
            ),
            tools=[publish],
            budget=Budget(max_steps=4),
        )
        consulted: list[str] = []

        # A new run is made durable here; a resumed run gets its save port from the desk.
        def start(ctx: AguiStartContext) -> AguiStart:
            if ctx.resuming:
                return AguiStart()
            return AguiStart(input="Publish the harbour article.", durable=desk.durable_run())

        def actor(request: HttpRequest) -> str | HttpResponse:
            user = request.headers.get("x-user")
            return HttpResponse(status=401, headers={}, body=nothing()) if user is None else user

        def can_answer(actor: str, record: ApprovalRecord, _answer: ApprovalAnswer) -> object:
            consulted.append(record.request_id)
            return actor == "editor"

        def assign(_events: Sequence[Interrupted], _ctx: AguiAssignContext) -> RecordOptions:
            return RecordOptions(assignees=["editor"], ttl_ms=86_400_000)

        serve = agui_router(
            agents={"writer": writer},
            start=start,
            approvals=AguiApprovals(desk=desk, actor=actor, can_answer=can_answer, assign=assign),
        )

        async def post(**fields: JsonValue) -> HttpResponse:
            body: dict[str, JsonValue] = {
                "threadId": "t",
                "runId": "r",
                "messages": [],
                "tools": [],
                "context": [],
            }
            request = HttpRequest(
                url="http://localhost/agents/writer/runs",
                method="POST",
                headers={"content-type": "application/json", "x-user": "editor"},
                body=json.dumps({**body, **fields}).encode(),
            )
            return await serve(request, AbortController().signal)

        interrupted = await outcome_of(await post())
        approve: JsonValue = [
            {
                "interruptId": first_interrupt_id(interrupted),
                "status": "resolved",
                "payload": {"answer": "approved"},
            }
        ]

        # The editor approves; publish starts and its process dies: the stream never ends. The
        # browser keeps reading it in the background; the test stops reading once it is done.
        dying = await post(resume=approve)
        self.assertEqual(dying.status, 200)
        reading = asyncio.create_task(read_text(dying))

        async def stop_reading() -> None:
            reading.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await reading

        self.addAsyncCleanup(stop_reading)
        await asyncio.wait_for(begun.wait(), 5)

        # While the lease is live, another execution may still be running it.
        clock.time += LEASE_MS - 1
        self.assertEqual((await post(resume=approve)).status, 409)

        # Once it has expired, the same resume recovers the run from its latest save. publish may
        # have run, so a human decides whether to run it again.
        clock.time += 1
        recovered = await outcome_of(await post(resume=approve))
        unknown_outcome: JsonValue = {
            "type": "interrupt",
            "interrupts": [
                {
                    "reason": "outcome_unknown",
                    "toolCallId": "call-1",
                    "metadata": {"lugos": {"effect": "write", "idempotencyKey": keys[0]}},
                }
            ],
        }
        self.assertEqual(shaped(recovered, unknown_outcome), unknown_outcome)
        unknown = first_interrupt_id(recovered)
        # Until it is answered, a resend lists it again, with its kind and key.
        self.assertEqual(await outcome_of(await post(resume=approve)), recovered)

        # A retry runs with the original input under the same key: an edited input gets 400,
        # before the policy is even asked.
        consulted.clear()
        edited: JsonValue = [
            {
                "interruptId": unknown,
                "status": "resolved",
                "payload": {"answer": "approved", "input": {}},
            }
        ]
        self.assertEqual((await post(resume=edited)).status, 400)
        self.assertEqual(consulted, [])

        retried: JsonValue = [
            {"interruptId": unknown, "status": "resolved", "payload": {"answer": "approved"}}
        ]
        self.assertEqual(await outcome_of(await post(resume=retried)), {"type": "success"})
        self.assertEqual(keys, [keys[0], keys[0]])

        # The run has ended: a resend gets 409 and runs nothing.
        self.assertEqual((await post(resume=retried)).status, 409)
        self.assertEqual(len(keys), 2)
