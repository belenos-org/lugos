# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Property cases of `transition`: generated runs, driven as a shell drives them."""

import json
from collections.abc import Iterator
from dataclasses import dataclass, field, replace
from pathlib import Path

from lugos.core import (
    AgentEvent,
    ApprovalAnswer,
    ApprovalNeeded,
    Approved,
    Coded,
    ConversationExchange,
    ConversationRef,
    Decision,
    Denied,
    Deny,
    FinishPart,
    FinishReason,
    Guide,
    HookName,
    Interrupt,
    Interrupted,
    InvalidInput,
    JournalEntry,
    JsonFormat,
    PartialUsage,
    Proceed,
    ProviderDataPart,
    ReportedUsage,
    Returned,
    RunFailed,
    RunFinished,
    SaveEntry,
    SaveState,
    SerializableError,
    StepStarted,
    SystemMessage,
    TextDeltaPart,
    TextFormat,
    TextPart,
    Threw,
    ToolCall,
    ToolCalled,
    ToolOutcome,
    ToolResultReported,
    ToolSpec,
    UnknownOutcome,
    Usage,
    UsageReported,
    UserMessage,
    add_usage,
    event_from_json,
    event_to_json,
    run_state_from_json,
    run_state_to_json,
)
from lugos.core._domain.budget import Budget
from lugos.core._domain.model_call import ErrorPart, ModelStreamPart, PreparedRequest
from lugos.core._domain.transition import (
    Aborted,
    AppendConversation,
    Appended,
    CallModel,
    CheckOutput,
    Command,
    ConsultAfterModel,
    ConsultAfterTool,
    ConsultBeforeModel,
    ConsultBeforeTool,
    Decided,
    Emit,
    Failed,
    LeaseLost,
    LoadConversation,
    Loaded,
    LoopInput,
    ModelAborted,
    ModelEnded,
    ModelPart,
    OutputChecked,
    Persist,
    Prepared,
    PrepareModel,
    Recovering,
    RunState,
    RunTools,
    Saved,
    Setup,
    Start,
    StoreFailed,
    ToolChecked,
    ToolSettled,
    initial_run_state,
    restore_run_state,
    transition,
)
from lugos.testing import OfflineTestCase

from ..support.seeded import Seeded

FIXTURES = Path(__file__).resolve().parents[4] / "conformance" / "fixtures"
SYSTEM = SystemMessage(content="Answer.")
LOOK = ToolSpec(name="look", description="Looks.", input_schema={"type": "object"})
SAVE = ToolSpec(name="save", description="Saves.", input_schema={"type": "object"})
ANSWER = ToolSpec(name="answer", description="Answers.", input_schema={"type": "object"})
HOOKS: tuple[HookName, ...] = ("beforeModel", "afterModel", "beforeTool", "afterTool")
RUNS = 200


@dataclass
class Execution:
    """What one execution of a run did, from its `Start` to its end."""

    start: RunState
    state: RunState
    events: list[AgentEvent] = field(default_factory=list[AgentEvent])
    checkpoints: list[SaveState] = field(default_factory=list[SaveState])
    inputs: int = 0
    recovered: str | None = None
    journal: dict[str, JournalEntry] = field(default_factory=dict[str, JournalEntry])
    crashed: bool = False
    lost: list[Usage] = field(default_factory=list[Usage])
    """The usage held behind a save answered lost, which the execution holding the run charges."""


class Shell:
    """Drives `transition` as a run's shell does, answering each command with generated facts."""

    def __init__(self, random: Seeded, test: OfflineTestCase) -> None:
        """Keep the generator, and the test case that checks each step."""
        self.random = random
        self.test = test
        self.ids = 0

    def next_id(self, prefix: str) -> str:
        """Return a new id."""
        self.ids += 1
        return f"{prefix}{self.ids}"

    def setup(self) -> Setup:
        """Return a generated agent setup."""
        r = self.random
        hooks: tuple[HookName, ...] = tuple(hook for hook in HOOKS if r.chance(0.4))
        end_on = "answer" if r.chance(0.25) else None
        budget = Budget(
            max_steps=r.int(1, 4),
            max_input_tokens=r.int(300, 3000) if r.chance(0.3) else None,
            max_output_tokens=r.int(5, 300) if r.chance(0.5) else None,
        )
        return Setup(
            budget=budget,
            tools=(LOOK, SAVE, ANSWER),
            hooks=hooks,
            prepares=r.chance(0.2),
            format=JsonFormat(schema={"type": "object"}) if r.chance(0.2) else TextFormat(),
            end_on=end_on,
            stream_text=r.pick(("live", "held", "none")),
        )

    def run(self, state: RunState, start: Start) -> Execution:
        """Run `state` from `start` until it ends, checking each transition.

        As the run's shell does, each fact's commands run before the next fact is fed; once the run
        is finished, only events and the save in flight still run, and an abort takes the place of
        any other command.
        """
        point = None if start.recovering is None else start.recovering.point
        journal = {entry.key: entry for entry in state.journal}
        execution = Execution(start=state, state=state, recovered=point, journal=journal)
        work: list[Command | Iterator[LoopInput]] = []

        def feed(input: LoopInput) -> None:
            execution.inputs += 1
            self.test.assertLess(execution.inputs, 2000, "the run does not end")
            next = transition(execution.state, input)
            # Purity: the same state and input give the same result.
            self.test.assertEqual(next, transition(execution.state, input))
            execution.state = next.state
            work.extend(reversed(next.commands))

        feed(start)
        while work and not execution.crashed:
            item = work.pop()
            finished = execution.state.status == "finished"
            if isinstance(item, Iterator):
                fact = None if finished else next(item, None)
                if fact is not None:
                    work.append(item)
                    feed(fact)
            elif isinstance(item, (Emit, Persist)):
                facts = self.answer(execution, item)
                if facts:
                    feed(facts[0])
            elif finished:
                continue
            elif self.random.chance(0.01):
                feed(Aborted())
            else:
                work.append(iter(self.answer(execution, item)))
        return execution

    def answer(self, execution: Execution, command: Command) -> list[LoopInput]:
        """Return the facts that answer one command."""
        r = self.random
        match command:
            case Persist(save=save):
                if isinstance(save, SaveState):
                    execution.checkpoints.append(save)
                if isinstance(save, SaveEntry):
                    execution.journal[save.entry.key] = save.entry
                    # The process may die once a begin is saved, before the tool call settles.
                    execution.crashed = save.point == "begin" and r.chance(0.3)
                if r.chance(0.02):
                    execution.lost = [
                        held.event.usage
                        for held in execution.state.after
                        if isinstance(held, Emit) and isinstance(held.event, UsageReported)
                    ]
                    return [LeaseLost()]
                if r.chance(0.02):
                    return [StoreFailed(message="disk full")]
                return [Saved()]
            case Emit(event=event):
                execution.events.append(event)
                return []
            case (
                ConsultBeforeModel()
                | ConsultAfterModel()
                | ConsultBeforeTool()
                | ConsultAfterTool()
            ):
                decision: Decision = r.pick(
                    (
                        Proceed(),
                        Proceed(),
                        Proceed(),
                        Guide(feedback="Try again."),
                        Deny(reason="No."),
                        Interrupt(reason="Ask."),
                    )
                )
                return [
                    Decided(
                        consult=command,
                        decision=decision,
                        request_id=self.next_id("q"),
                        effect="read",
                    )
                ]
            case CallModel():
                return self.reply()
            case PrepareModel(request=request):
                extra = UserMessage(content=(TextPart(text="Recall."),))
                choices = (
                    request,
                    PreparedRequest(messages=(*request.messages, extra), tools=request.tools[:1]),
                    PreparedRequest(messages=request.messages[1:], tools=request.tools),
                    PreparedRequest(
                        messages=request.messages,
                        tools=(*request.tools, replace(LOOK, name="other")),
                    ),
                )
                return [Prepared(request=r.pick(choices))]
            case RunTools(calls=calls):
                facts: list[LoopInput] = []
                for call in calls:
                    if call.unknown:
                        outcome: ToolOutcome = UnknownOutcome(
                            request_id=self.next_id("q"), effect="write", idempotent=r.chance(0.5)
                        )
                        facts.append(ToolSettled(index=call.index, outcome=outcome))
                    elif call.name == "save" and call.begun is None and r.chance(0.8):
                        facts.append(ToolChecked(call=call))
                    else:
                        facts.append(
                            ToolSettled(index=call.index, outcome=self.outcome(), begun=call.begun)
                        )
                return facts
            case CheckOutput(value=value):
                issues = ("not an object",) if r.chance(0.3) else ()
                return [OutputChecked(value=value, parsed=value, issues=issues)]
            case LoadConversation():
                exchanges = tuple(
                    ConversationExchange(
                        run_id=f"old{at}", input="Before?", output=r.pick(("Yes.", {"n": at}))
                    )
                    for at in range(r.int(0, 2))
                )
                return [Loaded(exchanges=exchanges)]
            case AppendConversation(exchange=exchange, output=output):
                return [Appended(output=output, parsed=exchange.output)]

    def outcome(self) -> ToolOutcome:
        """Return a generated outcome of a tool call."""
        r = self.random
        usage = (
            PartialUsage(input_tokens=r.int(-1, 9), estimated=r.chance(0.5))
            if r.chance(0.3)
            else None
        )
        choices: tuple[ToolOutcome, ...] = (
            Returned(value="seen", usage=usage),
            Returned(value={"done": True}, usage=usage),
            Coded(code="tool_timeout", message="slow", usage=usage),
            Threw(error=SerializableError(name="TypeError", message="bad"), usage=usage),
            InvalidInput(issues=("x is required",), usage=usage),
            ApprovalNeeded(request_id=self.next_id("q"), effect="write", usage=usage),
            ApprovalNeeded(request_id=self.next_id("q"), effect="read", carry=None, usage=usage),
        )
        return r.pick(choices)

    def reply(self) -> list[LoopInput]:
        """Return the facts of one model call's stream."""
        r = self.random
        message_id = self.next_id("m")
        parts: list[ModelStreamPart] = []
        if r.chance(0.2):
            parts.append(ProviderDataPart(source="test", data={"k": 1}))
        for _ in range(r.int(0, 2)):
            parts.append(TextDeltaPart(delta=r.pick(("Hi", '{"a":1}', "{"))))
        for _ in range(r.int(0, 3) if r.chance(0.6) else 0):
            name = r.pick(("look", "save", "answer", "missing"))
            input = r.pick(("{}", '{"x":1}', "{"))
            parts.append(ToolCall(call_id=self.next_id("c"), name=name, input=input))
        if r.chance(0.05):
            parts.append(
                ErrorPart(
                    error=r.pick((TypeError("bad"), {"status": 500})),
                    request_sent=r.pick((None, False)),
                )
            )
        if r.chance(0.9):
            usage = ReportedUsage(
                input_tokens=r.int(-1, 50),
                output_tokens=r.int(0, 20),
                reasoning_tokens=r.pick((None, 3)),
            )
            unified = r.pick(("stop", "stop", "tool-calls", "length", "other"))
            parts.append(
                FinishPart(
                    finish_reason=FinishReason(unified=unified),
                    usage=usage if r.chance(0.8) else None,
                )
            )
        facts: list[LoopInput] = [ModelPart(message_id=message_id, part=part) for part in parts]
        if r.chance(0.04):
            return [*facts[: r.int(0, len(facts))], ModelAborted()]
        if r.chance(0.03):
            facts.append(Failed(error=SerializableError(name="ProviderError", message="down")))
        return [*facts, ModelEnded()]


def answers(state: RunState, random: Seeded) -> dict[str, ApprovalAnswer]:
    """Return a generated answer to each approval request of an interrupted state."""
    choices: tuple[ApprovalAnswer, ...] = (
        Approved(),
        Approved(input={"x": 2}),
        Approved(content="ok"),
        Denied(),
        Denied(reason="No."),
    )
    return {request.request_id: random.pick(choices) for request in state.requests}


class TransitionPropertiesTest(OfflineTestCase):
    """Generated runs keep the loop's invariants."""

    def test_seeded_draws(self) -> None:
        """The core's own seeded generator draws the reference's values for its seed."""
        fixture = json.loads((FIXTURES / "seeded.json").read_text("utf-8"))
        random = Seeded(fixture["seed"])
        self.assertEqual([random.next() for _ in fixture["draws"]], fixture["draws"])

    def test_generated_runs(self) -> None:
        """FR-FU5: given 200 runs generated with seed 1414 (hooks, budgets, tools, replies,
        decisions, tool outcomes, saves that fail or are answered lost, aborts, resumes and
        recoveries), when each is driven through transition, then each transition is pure, each
        execution ends with exactly one run.finished or run.error, last, after which an input
        changes nothing, its usage events sum to every charge of its usage, a failed save's
        included, except the usage held behind a save answered lost, its steps count up within the
        budget, each tool result follows its tool call, and every event round-trips through its JSON
        form
        """
        random = Seeded(1414)
        ended: set[str] = set()
        for case in range(RUNS):
            with self.subTest(case=case):
                shell = Shell(random, self)
                setup = shell.setup()
                user = UserMessage(content=(TextPart(text="Look."),))
                state = initial_run_state(f"agent{case}", [SYSTEM, user], setup)
                if random.chance(0.2):
                    state = replace(state, conversation=ConversationRef(id="conv", input="Look."))
                start = Start(run_id=f"run{case}", at=7, model="m", aborted=random.chance(0.03))
                for _ in range(4):
                    execution = shell.run(state, start)
                    if not execution.crashed:
                        self.check(execution, setup)
                        last = execution.events[-1]
                        ended.add(
                            type(last).__name__
                            if not isinstance(last, RunFinished)
                            else last.stop_reason
                        )
                        if isinstance(last, RunFailed):
                            ended.add(str(last.error.code))
                    interrupted = [
                        event.state for event in execution.events if isinstance(event, Interrupted)
                    ]
                    checkpoints = [
                        save for save in execution.checkpoints if save.point != "interrupt"
                    ]
                    run_id = execution.state.run_id
                    if interrupted and not execution.crashed:
                        # Resume from the interrupt's state, after a JSON round trip.
                        saved = run_state_from_json(
                            json.loads(json.dumps(run_state_to_json(interrupted[0])))
                        )
                        state = restore_run_state(state.agent, saved, setup)
                        start = Start(
                            run_id=run_id, at=8, model="m", approvals=answers(state, random)
                        )
                    elif checkpoints and (execution.crashed or random.chance(0.5)):
                        # Recover from the latest checkpoint, as after a process death.
                        checkpoint = checkpoints[-1]
                        point = checkpoint.point
                        assert point != "interrupt"
                        restored = restore_run_state(state.agent, checkpoint.state, setup)
                        # A durable run starts with its record's journal.
                        state = replace(restored, journal=tuple(execution.journal.values()))
                        recovering = Recovering(point=point, message_id=shell.next_id("m"))
                        start = Start(run_id=run_id, at=9, model="m", recovering=recovering)
                    else:
                        break
        # The generated runs reach every way a run ends.
        self.assertLessEqual(
            {"end", "max_steps", "budget", "aborted", "interrupted", "denied", "RunFailed"}
            | {"lease_lost", "run_store_failed"},
            ended,
        )

    def check(self, execution: Execution, setup: Setup) -> None:
        """Check the invariants of one execution."""
        events, state = execution.events, execution.state
        self.assertEqual(state.status, "finished")
        terminal = [
            at for at, event in enumerate(events) if isinstance(event, (RunFinished, RunFailed))
        ]
        self.assertEqual(terminal, [len(events) - 1])
        after = transition(state, Aborted())
        self.assertEqual((after.state, after.commands), (state, ()))
        usage = execution.start.usage
        for event in events:
            if isinstance(event, UsageReported):
                usage = add_usage(usage, event.usage)
        # Every charge is reported, a failed save's held usage included, but the usage held behind a
        # save answered lost, which the execution that continues from the record charges.
        for held in execution.lost:
            usage = add_usage(usage, held)
        self.assertEqual(usage, state.usage)
        steps = [event.step for event in events if isinstance(event, StepStarted)]
        # A model call lost at the `model` checkpoint is not a step: its step starts again.
        first = execution.start.step + (0 if execution.recovered == "model" else 1)
        self.assertEqual(steps, list(range(first, first + len(steps))))
        self.assertLessEqual(steps[-1] if steps else 0, setup.budget.max_steps)
        called = {call.call_id for call in execution.start.batch}
        reported: list[str] = []
        for event in events:
            if isinstance(event, ToolCalled):
                called.add(event.call.call_id)
            if isinstance(event, ToolResultReported):
                self.assertIn(event.result.call_id, called)
                reported.append(event.result.call_id)
            self.assertEqual(event_from_json(json.loads(json.dumps(event_to_json(event)))), event)
        self.assertEqual(len(reported), len(set(reported)))
