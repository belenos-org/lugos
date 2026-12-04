# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/tools/test/acceptance/agent-tool.test.ts
"""FR-CTX20 to FR-CTX24 (plan.md, M13; ADR 0016, section 11): agent_tool runs a child agent inside
a tool call. Its outcome becomes the tool's, its usage is charged to the parent, its interrupts
surface as the parent's returned ask, and its ids derive from the parent call's idempotency key.
"""

import asyncio
import json
from collections.abc import AsyncIterable, Callable, Sequence
from dataclasses import dataclass, replace
from typing import Literal

from lugos.core import (
    UNSET,
    AbortController,
    Agent,
    AgentEvent,
    ApprovalRequest,
    Approvals,
    Approved,
    Budget,
    Decision,
    Denied,
    Effect,
    Elicitation,
    FinishPart,
    FinishReason,
    IdGen,
    Interrupt,
    Interrupted,
    JournalEntry,
    JsonValue,
    LugosError,
    Middleware,
    ModelStreamPart,
    PrepareContext,
    PreparedRequest,
    Proceed,
    ReportedUsage,
    RunFinished,
    RunStarted,
    Save,
    SaveEntry,
    SaveState,
    SerializedRunState,
    StepContext,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolCalled,
    ToolContext,
    ToolElicitation,
    ToolMessage,
    ToolResult,
    ToolResultReported,
    Usage,
    UsageReported,
    define_agent,
    event_to_json,
    run_state_from_json,
    run_state_to_json,
)
from lugos.testing import FakeModel, OfflineAsyncTestCase, fake_model
from lugos.tools import agent_tool

Turn = Sequence[ModelStreamPart]


@dataclass(frozen=True)
class Depth:
    """The caller's context of FR-CTX24: how deep a run is in its subagents."""

    depth: int


def call_turn(
    calls: Sequence[tuple[str, str, JsonValue]], usage: ReportedUsage | None = None
) -> list[ModelStreamPart]:
    """Return a reply that requests the given (call id, name, input) tool calls."""
    parts: list[ModelStreamPart] = [
        ToolCall(call_id=call_id, name=name, input=json.dumps(input, separators=(",", ":")))
        for call_id, name, input in calls
    ]
    parts.append(FinishPart(finish_reason=FinishReason(unified="tool-calls"), usage=usage))
    return parts


def text_turn(text: str, usage: ReportedUsage | None = None) -> list[ModelStreamPart]:
    """Return a text reply."""
    return [
        TextDeltaPart(delta=text),
        FinishPart(finish_reason=FinishReason(unified="stop"), usage=usage),
    ]


def delegate(call_id: str = "p1") -> list[ModelStreamPart]:
    """Return the parent's reply that delegates."""
    return call_turn([(call_id, "delegate", {"task": "Do it."})])


async def collect(events: AsyncIterable[AgentEvent]) -> list[AgentEvent]:
    """Every event of a run."""
    return [event async for event in events]


def results_in(events: Sequence[AgentEvent]) -> list[ToolResult]:
    """Return the tool results of a run's events."""
    return [event.result for event in events if isinstance(event, ToolResultReported)]


def interrupts_in(events: Sequence[AgentEvent]) -> list[Interrupted]:
    """Return the interrupts of a run's events."""
    return [event for event in events if isinstance(event, Interrupted)]


def usage_in(events: Sequence[AgentEvent]) -> list[Usage]:
    """Return the usage of a run's `usage` events."""
    return [event.usage for event in events if isinstance(event, UsageReported)]


def finished_in(events: Sequence[AgentEvent]) -> RunFinished | None:
    """Return the last `run.finished` of a run's events."""
    finished = [event for event in events if isinstance(event, RunFinished)]
    return finished[-1] if finished else None


def text_of(value: JsonValue) -> str:
    """Return the JSON text of a value, to look for words in it."""
    return json.dumps(value)


def code_of(output: JsonValue) -> JsonValue:
    """Return the `code` of a tool error's output."""
    return output.get("code") if isinstance(output, dict) else None


def child_tool(
    name: str,
    effect: Effect,
    seen: list[str],
    *,
    needs_approval: bool = False,
    execute: Callable[[JsonValue, ToolContext], object] | None = None,
) -> Tool[JsonValue]:
    """Return a tool the child's model may call; `seen` records each execution."""

    def record(_input: JsonValue, ctx: ToolContext) -> object:
        seen.append(f"{name}:{ctx.idempotency_key}")
        return f"{name} done"

    return Tool(
        name=name,
        description=f"The {name} tool.",
        input_schema={"type": "object"},
        effect=effect,
        execute=record if execute is None else execute,
        needs_approval=needs_approval,
    )


def child_of(
    script: Sequence[Turn],
    tools: Sequence[Tool[JsonValue]] = (),
    middleware: Sequence[Middleware] = (),
    budget: Budget | None = None,
) -> tuple[FakeModel, Callable[[IdGen], Agent]]:
    """Return a child factory over one scripted model, which keeps its place across segments."""
    model = fake_model(script)

    def factory(ids: IdGen) -> Agent:
        return define_agent(
            name="child",
            model=model,
            tools=tools,
            middleware=middleware,
            budget=budget or Budget(max_steps=4),
            ids=ids,
        )

    return model, factory


def parent_of(
    tool: Tool[str], script: Sequence[Turn], end_on: bool = False
) -> tuple[FakeModel, Agent]:
    """Return a parent over `tool` and its script; `end_on` ends it with the tool's value."""
    model = fake_model(script)
    agent = define_agent(
        name="parent",
        model=model,
        tools=[tool],
        budget=Budget(max_steps=4),
        end_on=tool.name if end_on else None,
    )
    return model, agent


def simple(name: str, factory: Callable[[IdGen], Agent], effect: Effect = "read") -> Tool[str]:
    """Return an agent tool named `name` over `factory`."""
    return agent_tool(name=name, description="Delegates.", effect=effect, child=factory)


class OutcomesTest(OfflineAsyncTestCase):
    """agent_tool: outcomes."""

    async def test_outcomes(self) -> None:
        """FR-CTX20: given agentTool with onEvent, over a child that ends with output "done",
        children that stop with max_steps, budget and a run.error coded x, and a parent aborted
        while its child waits, when each parent runs, then the tool result is "done", each stop
        gives a tool_failed result naming the reason or the code, and on the abort onEvent receives
        the child run.finished with aborted and the parent ends aborted
        """

        async def outcome(factory: Callable[[IdGen], Agent]) -> ToolResult:
            _, agent = parent_of(
                simple("delegate", factory), [delegate(), text_turn("Parent done.")]
            )
            return results_in(await collect(agent.run("Go.")))[0]

        seen: list[str] = []
        _, done = child_of([text_turn("done")])
        self.assertEqual(
            await outcome(done),
            ToolResult(call_id="p1", name="delegate", kind="value", output="done"),
        )

        _, looping = child_of(
            [call_turn([("c1", "look", {})])],
            [child_tool("look", "read", seen)],
            budget=Budget(max_steps=1),
        )
        max_steps = await outcome(looping)
        self.assertEqual((max_steps.kind, code_of(max_steps.output)), ("error", "tool_failed"))
        self.assertIn("max_steps", text_of(max_steps.output))

        _, spending = child_of(
            [call_turn([("c1", "look", {})], ReportedUsage(input_tokens=5, output_tokens=10))],
            [child_tool("look", "read", seen)],
            budget=Budget(max_steps=4, max_output_tokens=10),
        )
        budget = await outcome(spending)
        self.assertEqual((budget.kind, code_of(budget.output)), ("error", "tool_failed"))
        self.assertIn("budget", text_of(budget.output))

        def broken(_ctx: PrepareContext, _request: PreparedRequest) -> PreparedRequest:
            raise LugosError("x", "the child broke")

        _, failing = child_of([text_turn("never")], [], [Middleware(prepare_model=broken)])
        failed = await outcome(failing)
        self.assertEqual((failed.kind, code_of(failed.output)), ("error", "tool_failed"))
        self.assertIn("x", text_of(failed.output))
        self.assertIn("the child broke", text_of(failed.output))

        # The abort: the child's tool waits until its signal fires.
        started = asyncio.Event()

        async def wait(_input: JsonValue, ctx: ToolContext) -> object:
            started.set()
            await ctx.signal.wait()
            ctx.signal.throw_if_aborted()
            return "never"

        child_events: list[AgentEvent] = []
        child_finished = asyncio.Event()

        def on_event(event: AgentEvent) -> None:
            child_events.append(event)
            if isinstance(event, RunFinished):
                child_finished.set()

        _, slow = child_of(
            [call_turn([("c1", "wait", {})])], [child_tool("wait", "read", seen, execute=wait)]
        )
        tool = agent_tool(
            name="delegate", description="Delegates.", effect="read", child=slow, on_event=on_event
        )
        _, agent = parent_of(tool, [delegate()])
        controller = AbortController()
        run = agent.run("Go.", signal=controller.signal)
        parent_events = asyncio.ensure_future(collect(run))
        await started.wait()
        controller.abort()
        await parent_events
        await asyncio.wait_for(child_finished.wait(), 5)
        self.assertEqual(child_events[-1], RunFinished(stop_reason="aborted"))
        self.assertEqual((await run.result).stop_reason, "aborted")

        # An on_event that raises stops the child, and its usage is still charged, once.
        sinking_model, sinking = child_of(
            [
                call_turn([("c1", "look", {})], ReportedUsage(input_tokens=100, output_tokens=70)),
                text_turn("done", ReportedUsage(input_tokens=10, output_tokens=10)),
            ],
            [child_tool("look", "read", seen)],
        )

        def sink(event: AgentEvent) -> None:
            if isinstance(event, ToolCalled):
                raise ConnectionError("sink down")

        throwing = agent_tool(
            name="delegate", description="Delegates.", effect="read", child=sinking, on_event=sink
        )
        one = ReportedUsage(input_tokens=1, output_tokens=1)
        _, sunk = parent_of(
            throwing,
            [
                call_turn([("p1", "delegate", {"task": "Do it."})], one),
                text_turn("Parent done.", one),
            ],
        )
        handle = sunk.run("Go.")
        sunk_events = await collect(handle)
        await asyncio.sleep(0.02)
        first = results_in(sunk_events)[0]
        self.assertEqual((first.kind, code_of(first.output)), ("error", "tool_failed"))
        self.assertIn("sink down", text_of(first.output))
        self.assertEqual(len(sinking_model.requests), 1)
        self.assertEqual((await handle.result).usage, Usage(input_tokens=102, output_tokens=72))

    async def test_usage(self) -> None:
        """FR-CTX21: given a parent with budget { maxOutputTokens: 100 } and an agentTool whose
        child's model reports outputTokens: 70, when the parent runs, then a usage event emitted
        when the tool call settles and before its tool.result carries the child's usage,
        RunResult.usage includes it, and the parent's next request has maxOutputTokens reduced by
        it, or the run stops with budget when nothing is left
        """

        async def run(child_output: int) -> tuple[list[AgentEvent], FakeModel, Usage, str | None]:
            _, child = child_of(
                [text_turn("done", ReportedUsage(input_tokens=30, output_tokens=child_output))]
            )
            model = fake_model(
                [
                    call_turn(
                        [("p1", "delegate", {"task": "Do it."})],
                        ReportedUsage(input_tokens=10, output_tokens=5),
                    ),
                    text_turn("Parent done.", ReportedUsage(input_tokens=40, output_tokens=2)),
                ]
            )
            agent = define_agent(
                name="parent",
                model=model,
                tools=[simple("delegate", child)],
                budget=Budget(max_steps=4, max_output_tokens=100),
            )
            handle = agent.run("Go.")
            events = await collect(handle)
            result = await handle.result
            return events, model, result.usage, result.stop_reason

        events, model, usage, _ = await run(70)
        kinds = [
            f"usage:{event.usage.output_tokens}"
            if isinstance(event, UsageReported)
            else str(event_to_json(event)["type"])
            for event in events
        ]
        self.assertIn("usage:70", kinds)
        charged = kinds.index("usage:70")
        self.assertGreater(charged, kinds.index("tool.call"))
        self.assertLess(charged, kinds.index("tool.result"))
        self.assertIn(Usage(input_tokens=30, output_tokens=70), usage_in(events))
        self.assertEqual(usage, Usage(input_tokens=80, output_tokens=77))
        self.assertEqual(model.requests[1].max_output_tokens, 100 - 5 - 70)

        _, spent_model, _, stop_reason = await run(95)
        self.assertEqual(stop_reason, "budget")
        self.assertEqual(len(spent_model.requests), 1)

        # A child whose usage is estimated is charged to the parent as estimated.
        _, unsure = child_of([text_turn("done", ReportedUsage(output_tokens=10))])
        _, parent = parent_of(simple("delegate", unsure), [delegate(), text_turn("Parent done.")])
        estimated = await collect(parent.run("Go."))
        self.assertEqual(
            [usage.estimated for usage in usage_in(estimated) if usage.output_tokens == 10], [True]
        )


def interrupted(
    test: OfflineAsyncTestCase, events: Sequence[AgentEvent], state: SerializedRunState | None
) -> tuple[ApprovalRequest, SerializedRunState]:
    """Return the parent's one interrupt, and its state as a store would give it back."""
    test.assertEqual([type(event) for event in interrupts_in(events)], [Interrupted])
    if state is None:
        raise AssertionError("the parent did not interrupt")
    saved = run_state_from_json(json.loads(json.dumps(run_state_to_json(state))))
    return interrupts_in(events)[0].request, saved


def approve(request: ApprovalRequest, content: JsonValue) -> Approvals:
    """Approve an ask with `content`."""
    return {request.request_id: Approved(content=content)}


def decline(request: ApprovalRequest) -> Approvals:
    """Decline an ask."""
    return {request.request_id: Denied(action="decline")}


def properties_of(request: ApprovalRequest) -> dict[str, JsonValue]:
    """Return the properties of an ask's form."""
    assert request.elicitation is not None
    properties = request.elicitation.requested_schema.get("properties")
    assert isinstance(properties, dict)
    return properties


class InterruptsTest(OfflineAsyncTestCase):
    """agent_tool: interrupts."""

    async def test_interrupts(self) -> None:
        """FR-CTX22: given children whose interrupts are two approvals, a returned elicitation, a
        beforeModel hook's interrupt, and an elicitation with an approval, when each parent runs,
        ends interrupted, is serialized and resumed approved or declined, then the ask's form and
        carry describe the child's requests, an approved child resumes with the answers and the
        parent ends with the child's output, a declined one never resumes, the mixed child gives
        tool_failed, and each segment's usage is charged once
        """
        segment1 = ReportedUsage(input_tokens=11, output_tokens=3)
        segment2 = ReportedUsage(input_tokens=23, output_tokens=7)

        # Two approvals in one reply: approved with one field true and one false.
        seen: list[str] = []
        pay = child_tool("pay", "write", seen, needs_approval=True)
        mail = child_tool("mail", "external", seen, needs_approval=True)

        def approvals_child() -> tuple[FakeModel, Callable[[IdGen], Agent]]:
            return child_of(
                [
                    call_turn([("c1", "pay", {}), ("c2", "mail", {})], segment1),
                    text_turn("Paid, not mailed.", segment2),
                ],
                [pay, mail],
            )

        child_runs: list[str] = []

        def record_runs(event: AgentEvent) -> None:
            if isinstance(event, RunStarted):
                child_runs.append(event.run_id)

        first_model, first = approvals_child()
        tool = agent_tool(
            name="delegate",
            description="Delegates.",
            effect="write",
            child=first,
            on_event=record_runs,
        )
        _, parent = parent_of(tool, [delegate()], True)
        handle = parent.run("Go.")
        events = await collect(handle)
        request, saved = interrupted(self, events, (await handle.result).state)
        # The carry holds the child's state: server state, which no client receives.
        carry = request.carry
        assert isinstance(carry, dict)
        state = carry["state"]
        assert isinstance(state, dict)
        self.assertEqual(state["runId"], child_runs[0])
        approvals = state["approvals"]
        assert isinstance(approvals, list)
        ids = [each["requestId"] for each in approvals if isinstance(each, dict)]
        self.assertEqual(len(ids), 2)
        properties = properties_of(request)
        self.assertEqual(list(properties), ids)
        described = text_of(properties)
        for text in ("pay needs approval", "pay", "write", "mail", "external"):
            self.assertIn(text, described)
        self.assertIn(Usage(input_tokens=11, output_tokens=3), usage_in(events))

        pay_id, mail_id = (str(each) for each in ids)
        resumed = await collect(
            parent.run(resume=saved, approvals=approve(request, {pay_id: True, mail_id: False}))
        )
        self.assertEqual(seen, [f"pay:{child_runs[0]}:1:0"])
        self.assertEqual(
            finished_in(resumed), RunFinished(stop_reason="end", output="Paid, not mailed.")
        )
        charges = [*usage_in(events), *usage_in(resumed)]
        self.assertEqual(len([usage for usage in charges if usage.output_tokens == 3]), 1)
        self.assertEqual(len([usage for usage in charges if usage.output_tokens == 7]), 1)
        # The denied mail call was refused inside the child.
        last = first_model.requests[1].messages[-1]
        assert isinstance(last, ToolMessage)
        self.assertEqual([part.kind for part in last.content], ["value", "denied"])

        # The same asks declined: no child tool runs, and the child is not resumed.
        seen.clear()
        second_model, second = approvals_child()
        _, declining = parent_of(
            simple("delegate", second, "write"), [delegate(), text_turn("Not done.")]
        )
        declined_handle = declining.run("Go.")
        declined_events = await collect(declined_handle)
        declined_request, declined_saved = interrupted(
            self, declined_events, (await declined_handle.result).state
        )
        declined = await collect(
            declining.run(resume=declined_saved, approvals=decline(declined_request))
        )
        self.assertEqual(
            (results_in(declined)[0].call_id, results_in(declined)[0].kind), ("p1", "denied")
        )
        self.assertEqual(seen, [])
        self.assertEqual(len(second_model.requests), 1)
        finished = finished_in(declined)
        self.assertEqual(
            (finished.stop_reason, finished.output) if finished else None, ("end", "Not done.")
        )

        # A returned elicitation: its own form is forwarded, and the tool receives the content.
        answers: list[JsonValue] = []
        form: JsonValue = {
            "type": "object",
            "properties": {"city": {"type": "string"}},
            "required": ["city"],
        }
        assert isinstance(form, dict)

        def ask(_input: JsonValue, ctx: ToolContext) -> object:
            if ctx.answer is UNSET:
                return ToolElicitation(
                    elicitation=Elicitation(message="Which city?", requested_schema=form)
                )
            answers.append(ctx.answer)
            return "noted"

        ask_city = child_tool("ask_city", "read", seen, execute=ask)
        _, asking = child_of(
            [
                call_turn([("c1", "ask_city", {})], segment1),
                text_turn("Booked in Paris.", segment2),
            ],
            [ask_city],
        )
        _, elicit = parent_of(simple("delegate", asking), [delegate()], True)
        elicit_handle = elicit.run("Go.")
        elicit_events = await collect(elicit_handle)
        elicit_request, elicit_saved = interrupted(
            self, elicit_events, (await elicit_handle.result).state
        )
        self.assertEqual(
            elicit_request.elicitation, Elicitation(message="Which city?", requested_schema=form)
        )
        elicit_resumed = await collect(
            elicit.run(resume=elicit_saved, approvals=approve(elicit_request, {"city": "Paris"}))
        )
        self.assertEqual(answers, [{"city": "Paris"}])
        finished = finished_in(elicit_resumed)
        self.assertEqual(
            (finished.stop_reason, finished.output) if finished else None,
            ("end", "Booked in Paris."),
        )

        # A before_model hook's interrupt: described by its reason only.
        checked: list[bool] = []

        def gate(_ctx: StepContext) -> Decision:
            if checked:
                return Proceed()
            checked.append(True)
            return Interrupt(reason="Check the spending first")

        _, hooked = child_of([text_turn("Checked.", segment2)], [], [Middleware(before_model=gate)])
        _, hook = parent_of(simple("delegate", hooked), [delegate()], True)
        hook_handle = hook.run("Go.")
        hook_request, hook_saved = interrupted(
            self, await collect(hook_handle), (await hook_handle.result).state
        )
        hook_properties = properties_of(hook_request)
        self.assertEqual(len(hook_properties), 1)
        [(hook_field, hook_schema)] = hook_properties.items()
        assert isinstance(hook_schema, dict)
        self.assertEqual(
            (hook_schema.get("type"), hook_schema.get("description")),
            ("boolean", "Check the spending first"),
        )
        hook_resumed = await collect(
            hook.run(resume=hook_saved, approvals=approve(hook_request, {hook_field: True}))
        )
        finished = finished_in(hook_resumed)
        self.assertEqual(
            (finished.stop_reason, finished.output) if finished else None, ("end", "Checked.")
        )

        # An elicitation and an approval pending together: a flat form cannot hold both.
        _, mixed = child_of(
            [call_turn([("c1", "ask_city", {}), ("c2", "pay", {})])], [ask_city, pay]
        )
        _, mixed_parent = parent_of(simple("delegate", mixed), [delegate(), text_turn("Gave up.")])
        mixed_events = await collect(mixed_parent.run("Go."))
        self.assertEqual(interrupts_in(mixed_events), [])
        mixed_result = results_in(mixed_events)[0]
        self.assertEqual(
            (mixed_result.kind, code_of(mixed_result.output)), ("error", "tool_failed")
        )


class SavePortDouble:
    """A save port double: it records each save, and loses the one `kill` picks and all after."""

    def __init__(
        self, journal: Sequence[JournalEntry], kill: Callable[[Save], bool] = lambda _save: False
    ) -> None:
        """Start with the given journal and no save."""
        self._journal = tuple(journal)
        self._kill = kill
        self._dead = False
        self.saves: list[Save] = []

    @property
    def journal(self) -> Sequence[JournalEntry]:
        """The journal the run starts with."""
        return self._journal

    async def save(self, save: Save) -> Literal["ok", "lost"]:
        """Record the save, or lose it once the process is dead."""
        if self._dead or self._kill(save):
            self._dead = True
            return "lost"
        self.saves.append(save)
        return "ok"

    def entries(self) -> list[JournalEntry]:
        """Return the journal after the saves: each key's last entry."""
        by_key = {entry.key: entry for entry in self._journal}
        for save in self.saves:
            if isinstance(save, SaveEntry):
                by_key[save.entry.key] = save.entry
        return list(by_key.values())

    def checkpoint(self) -> SerializedRunState:
        """Return the state of the last checkpoint or interrupt."""
        states = [save.state for save in self.saves if isinstance(save, SaveState)]
        if not states:
            raise AssertionError("no checkpoint")
        return states[-1]


class IdsEventsAndContextTest(OfflineAsyncTestCase):
    """agent_tool: ids, events and context."""

    async def test_recovered_ids(self) -> None:
        """FR-CTX23: given a durable parent killed after its agent tool's journal entry began, a
        child factory that uses its ids, and the agent tool with effect external, then read, when
        the run is recovered, then the child's run id and its tools' idempotency keys are equal
        across the two executions and derive from the parent call's idempotencyKey
        """
        effects: Sequence[Effect] = ("external", "read")
        for effect in effects:
            run_ids: list[str] = []
            parent_keys: list[str] = []
            seen: list[str] = []

            # A process's parent model: the first one delegates; after the crash it only answers.
            def build(
                script: Sequence[Turn] | None = None,
                effect: Effect = effect,
                run_ids: list[str] = run_ids,
                parent_keys: list[str] = parent_keys,
                seen: list[str] = seen,
            ) -> Agent:
                def child(ids: IdGen) -> Agent:
                    return define_agent(
                        name="child",
                        model=fake_model([call_turn([("c1", "look", {})]), text_turn("done")]),
                        tools=[child_tool("look", "read", seen)],
                        budget=Budget(max_steps=3),
                        ids=ids,
                    )

                def on_event(event: AgentEvent) -> None:
                    if isinstance(event, RunStarted):
                        run_ids.append(event.run_id)

                tool = agent_tool(
                    name="delegate",
                    description="Delegates.",
                    effect=effect,
                    child=child,
                    on_event=on_event,
                )

                def recording(task: str, ctx: ToolContext) -> object:
                    parent_keys.append(ctx.idempotency_key)
                    return tool.execute(task, ctx)

                parent_script = [text_turn("Parent done.")] if script is None else script
                return parent_of(replace(tool, execute=recording), parent_script)[1]

            # The first process dies at the save after the child ran: the settle of an external
            # tool, the next checkpoint of a read one.
            def kill(save: Save, seen: list[str] = seen) -> bool:
                return len(seen) > 0 and save.point != "begin"

            killed = SavePortDouble([], kill)
            await collect(build([delegate()]).run("Go.", durable=killed))
            self.assertEqual(len(seen), 1)
            checkpoint = killed.checkpoint()

            recovering = SavePortDouble(killed.entries())
            recovered = await collect(build().run(resume=checkpoint, durable=recovering))
            if effect == "external":
                [unknown] = interrupts_in(recovered)
                self.assertIsNotNone(unknown.request.outcome_unknown)
                state = recovering.checkpoint()
                retrying = SavePortDouble(recovering.entries())
                approvals: Approvals = {unknown.request.request_id: Approved()}
                await collect(build().run(resume=state, approvals=approvals, durable=retrying))

            self.assertEqual(len(seen), 2, effect)
            self.assertEqual(len(parent_keys), 2)
            self.assertEqual(parent_keys[1], parent_keys[0])
            self.assertEqual(len(run_ids), 2)
            self.assertEqual(run_ids[1], run_ids[0])
            self.assertTrue(run_ids[0].startswith(f"{parent_keys[0]}:"))
            self.assertEqual(seen[1], seen[0])
            self.assertEqual(seen[0], f"look:{run_ids[0]}:1:0")

    async def test_events_and_context(self) -> None:
        """FR-CTX24: given agentTool with onEvent and a context mapping that adds a depth counter,
        when the parent runs, then onEvent receives every child event in order, the parent's
        stream holds none of them, and the child's tools receive the mapped context
        """
        contexts: list[object] = []

        def look(_input: JsonValue, ctx: ToolContext) -> object:
            contexts.append(ctx.context)
            return "seen"

        child_model = fake_model([call_turn([("c1", "look", {})]), text_turn("done")])
        child_events: list[AgentEvent] = []

        def child(ids: IdGen) -> Agent:
            return define_agent(
                name="child",
                model=child_model,
                tools=[
                    Tool(
                        name="look",
                        description="Looks.",
                        input_schema={"type": "object"},
                        effect="read",
                        execute=look,
                    )
                ],
                budget=Budget(max_steps=3),
                ids=ids,
            )

        def deeper(ctx: ToolContext) -> object:
            assert isinstance(ctx.context, Depth)
            return Depth(ctx.context.depth + 1)

        tool = agent_tool(
            name="delegate",
            description="Delegates.",
            effect="read",
            child=child,
            context=deeper,
            on_event=child_events.append,
        )
        parent = define_agent(
            name="parent",
            model=fake_model([delegate(), text_turn("Parent done.")]),
            tools=[tool],
            budget=Budget(max_steps=3),
        )
        parent_events = await collect(parent.run("Go.", context=Depth(0)))

        self.assertEqual(contexts, [Depth(1)])
        self.assertEqual(
            [event_to_json(event)["type"] for event in child_events],
            [
                "run.started",
                "step.started",
                "usage",
                "tool.call",
                "tool.result",
                "step.started",
                "text.delta",
                "usage",
                "run.finished",
            ],
        )
        first = child_events[0]
        child_run = first.run_id if isinstance(first, RunStarted) else ""
        self.assertNotIn(child_run, json.dumps([event_to_json(event) for event in parent_events]))
        self.assertEqual(len([e for e in parent_events if isinstance(e, RunStarted)]), 1)
        self.assertEqual([result.name for result in results_in(parent_events)], ["delegate"])
