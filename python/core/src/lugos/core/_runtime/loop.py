# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The shell: it executes the commands of `transition` and feeds their outcomes back as inputs.

It tells an abort from a failure by `signal.aborted` alone, and runs no command once the signal
fired, nor once the run is finished, but `Emit` and the save in flight. On abort it stops waiting
for a hook or a tool, which keeps running, its late result discarded (ADR 0018, section 6); a model
call's stream is closed without waiting for it.
"""

import asyncio
import inspect
from collections.abc import AsyncGenerator, AsyncIterator, Awaitable, Callable, Sequence
from dataclasses import dataclass, replace
from functools import partial
from typing import Generic, Never, TypeAlias, TypeGuard, TypeVar

from .._domain.content import parts_problem
from .._domain.decision import Decision, Interrupt, Proceed, ToolElicitation
from .._domain.errors import LugosError
from .._domain.events import AgentEvent
from .._domain.json import UNSET, JsonValue, is_json_value
from .._domain.model_call import ModelRequest, ModelStreamPart, PreparedRequest
from .._domain.outcomes import (
    ApprovalNeeded,
    Attached,
    Coded,
    InvalidInput,
    Returned,
    Save,
    Threw,
    ToolOutcome,
    UnknownOutcome,
)
from .._domain.serializable_error import SerializableError, to_serializable_error
from .._domain.tool_call import ToolContent, ToolError
from .._domain.transition import (
    Aborted,
    AppendConversation,
    Appended,
    CallModel,
    CheckOutput,
    Command,
    Consult,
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
    RunnableToolCall,
    RunState,
    RunTools,
    Saved,
    Start,
    StoreFailed,
    ToolChecked,
    ToolSettled,
    transition,
)
from .._domain.usage import PartialUsage
from .._ports.abort import AbortSignal
from .._ports.clock import IdGen
from .._ports.conversation_store import ConversationStore
from .._ports.middleware import Middleware, PrepareContext, StepContext
from .._ports.model import ModelPort
from .._ports.run_store import SavePort
from .._ports.tool import Invalid, Tool, ToolContext, Valid, Validator

_T = TypeVar("_T")
_Input = TypeVar("_Input")

Source: TypeAlias = AsyncGenerator[LoopInput, None]
"""The outcomes of one command, as they come; the last one ends it."""

_detached: set[object] = set()


def _detach(task: "asyncio.Future[_T]") -> None:
    """Keep a task the run stopped waiting for until it ends, and retrieve its outcome."""
    _detached.add(task)
    task.add_done_callback(
        lambda done: (_detached.discard(done), done.cancelled() or done.exception())
    )


@dataclass(frozen=True, slots=True)
class _Value(Generic[_T]):
    value: _T


@dataclass(frozen=True, slots=True, kw_only=True)
class LoopSetup:
    """What one run's shell needs: its ports, its tools and hooks, its signal, state and start."""

    model: ModelPort
    tools: Sequence[Tool[Never]]
    max_parallel_tools: int
    middleware: Sequence[Middleware]
    context: object
    ids: IdGen
    signal: AbortSignal
    check_output: Validator[JsonValue] | None = None
    conversation: tuple[ConversationStore, int] | None = None
    durable: SavePort | None = None
    state: RunState
    start: Start


def run_loop(setup: LoopSetup) -> AsyncGenerator[AgentEvent, None]:
    """Return the run's events; nothing runs until they are iterated."""
    shell = _Shell(setup)
    start = replace(setup.start, aborted=True) if setup.signal.aborted else setup.start
    return shell.drive(start)


class _Shell:
    def __init__(self, setup: LoopSetup) -> None:
        self.setup = setup
        self.state = setup.state
        self.tools = {tool.name: tool for tool in setup.tools}
        # The tool calls waiting for a slot and those running, shared by every `RunTools` command.
        self.waiting: list[tuple[RunnableToolCall, int]] = []
        self.running: list[asyncio.Future[LoopInput]] = []
        # The running calls in the order they settled, which is the order they drew their ids.
        self.settled: list[asyncio.Future[LoopInput]] = []
        self.pumping = False

    async def drive(self, first: LoopInput) -> AsyncGenerator[AgentEvent, None]:
        """Feed inputs to `transition` without recursion, and yield the events it emits.

        A work stack holds the commands left and the sources still open, and each outcome's
        commands run before the next outcome is awaited. Once the run is finished, or when the
        consumer stops, the open sources are closed.
        """
        work: list[Command | Source] = []

        def feed(input: LoopInput) -> None:
            moved = transition(self.state, input)
            self.state = moved.state
            work.extend(reversed(moved.commands))

        feed(first)
        try:
            while work:
                item = work.pop()
                if isinstance(item, AsyncGenerator):
                    if self.state.status == "finished":
                        await item.aclose()
                        continue
                    try:
                        outcome = await anext(item)
                    except StopAsyncIteration:
                        continue
                    work.append(item)
                    feed(outcome)
                elif isinstance(item, Emit):
                    yield item.event
                elif isinstance(item, Persist):
                    feed(await self._save(item.save))
                elif self.state.status == "finished":
                    continue
                elif self.setup.signal.aborted:
                    feed(Aborted())
                elif isinstance(item, RunTools):
                    # A begun call executes before new calls are checked.
                    for call in item.calls:
                        self.waiting.insert(
                            0 if call.begun else len(self.waiting), (call, item.step)
                        )
                    if not self.pumping:
                        work.append(self._pump())
                    self.pumping = True
                else:
                    work.append(self._source(item))
        finally:
            for item in work:
                if isinstance(item, AsyncGenerator):
                    await item.aclose()

    def _source(
        self,
        command: CallModel
        | PrepareModel
        | CheckOutput
        | LoadConversation
        | AppendConversation
        | Consult,
    ) -> Source:
        match command:
            case CallModel(request=request):
                return self._call_model(request)
            case PrepareModel():
                return self._prepare(command)
            case CheckOutput(value=value):
                return self._check_output(value)
            case LoadConversation(id=id):
                return self._load(id)
            case AppendConversation():
                return self._append(command)
            case _:
                return self._consult(command)

    def _step_context(self, step: int) -> StepContext:
        state = self.state
        return StepContext(
            run_id=state.run_id,
            step=step,
            messages=state.messages,
            usage=state.usage,
            context=self.setup.context,
        )

    async def _race(self, awaitable: Awaitable[_T], close: bool = False) -> _Value[_T] | None:
        """Await `awaitable` unless the signal fires first; then stop waiting and return None.

        What it awaits keeps running, unless `close` says to cancel it (a model call's stream);
        cancelling the waiting task does the same as an abort.
        """
        task = asyncio.ensure_future(awaitable)
        waiter = asyncio.ensure_future(self.setup.signal.wait())
        stopped = True
        try:
            await asyncio.wait((task, waiter), return_when=asyncio.FIRST_COMPLETED)
            stopped = self.setup.signal.aborted
        finally:
            waiter.cancel()
            if stopped:
                if close:
                    task.cancel()
                _detach(task)
        return None if stopped else _Value(task.result())

    async def _abortable(
        self, work: Callable[[], "_T | Awaitable[_T]"]
    ) -> _Value[_T] | Aborted | Failed:
        """Settle with what `work` gives, with `Aborted`, or with `Failed` when it raises."""
        try:
            value = work()
            if inspect.isawaitable(value):
                raced = await self._race(value)
                if raced is None:
                    return Aborted()
                return raced
            return Aborted() if self.setup.signal.aborted else _Value(value)
        except Exception as error:
            if self.setup.signal.aborted:
                return Aborted()
            return Failed(error=to_serializable_error(error))

    async def _consult(self, command: Consult) -> Source:
        """Run a hook through the middleware in declaration order, up to the first non-`Proceed`.

        A hook that raises fails the run; on abort, the run stops waiting for it.
        """
        ctx = self._step_context(command.step)
        decision: Decision = Proceed()
        outcome: LoopInput | None = None
        for middleware in self.setup.middleware:
            answer = await self._abortable(partial(_ask, middleware, command, ctx))
            if not isinstance(answer, _Value):
                outcome = answer
                break
            decision = decision if answer.value is None else answer.value
            if not isinstance(decision, Proceed):
                break
        if outcome is None:
            request_id = self.setup.ids.next() if isinstance(decision, Interrupt) else ""
            is_call = isinstance(command, ConsultBeforeTool)
            tool = self.tools.get(command.call.name) if is_call else None
            effect = None if tool is None else tool.effect
            outcome = Decided(
                consult=command, decision=decision, request_id=request_id, effect=effect
            )
        yield outcome

    async def _prepare(self, command: PrepareModel) -> Source:
        """Run the `prepare_model` pipeline in declaration order.

        Each hook gets the previous one's request. A hook that raises fails the run; on abort, the
        run stops waiting for it.
        """
        step = self._step_context(command.step)
        ctx = PrepareContext(
            run_id=step.run_id,
            step=step.step,
            messages=step.messages,
            usage=step.usage,
            context=step.context,
            signal=self.setup.signal,
        )
        prepared = command.request
        outcome: LoopInput | None = None
        for middleware in self.setup.middleware:
            answer = await self._abortable(partial(_rewrite, middleware, ctx, prepared))
            if not isinstance(answer, _Value):
                outcome = answer
                break
            prepared = prepared if answer.value is None else answer.value
        yield Prepared(request=prepared) if outcome is None else outcome

    async def _check_output(self, value: JsonValue) -> Source:
        """Validate a structured answer; a validator that raises fails the run, an abort stops."""
        check = self.setup.check_output
        answer = await self._abortable(
            lambda: Valid(value=value) if check is None else check(value)
        )
        if not isinstance(answer, _Value):
            yield answer
        elif isinstance(answer.value, Invalid):
            issues = tuple(issue.message for issue in answer.value.issues)
            yield OutputChecked(value=value, parsed=value, issues=issues)
        else:
            yield OutputChecked(value=answer.value.value, parsed=value)

    async def _save(self, save: Save) -> LoopInput:
        """Execute a save point: at once without a port; a port that raises fails the run."""
        if self.setup.durable is None:
            return Saved()
        try:
            kind = await self.setup.durable.save(save)
        except Exception as error:
            return StoreFailed(message=to_serializable_error(error).message)
        return Saved() if kind == "ok" else LeaseLost()

    async def _load(self, id: str) -> Source:
        """Load a conversation's history; a store that raises fails the run, an abort stops it."""
        if self.setup.conversation is None:
            yield Loaded(exchanges=())
            return
        store, last = self.setup.conversation
        loaded = await self._abortable(partial(store.load, id, last))
        if isinstance(loaded, Failed):
            yield _store_failed(loaded.error)
        else:
            yield Loaded(exchanges=tuple(loaded.value)) if isinstance(loaded, _Value) else loaded

    async def _append(self, command: AppendConversation) -> Source:
        """Append the run's exchange, awaited whatever the signal does.

        A store that raises fails the run with `conversation_failed`.
        """
        try:
            if self.setup.conversation is not None:
                await self.setup.conversation[0].append(command.id, command.exchange)
        except Exception as error:
            yield _store_failed(to_serializable_error(error))
            return
        yield Appended(output=command.output, parsed=command.exchange.output)

    async def _call_model(self, request: ModelRequest) -> Source:
        """Stream one model call.

        On abort it stops waiting for the next part, so a model that ignores its signal cannot hold
        the run, and closes the stream.
        """
        message_id = self.setup.ids.next()
        signal = self.setup.signal
        parts: AsyncIterator[ModelStreamPart] | None = None
        streaming = True
        outcome: LoopInput | None = None
        try:
            # Inside the try: a port that raises before returning its stream fails the model call.
            parts = aiter(self.setup.model.stream(request, signal))
            while True:
                arrived = await self._race(anext(parts, None), close=True)
                if arrived is None:
                    break
                if arrived.value is None:
                    streaming = False
                    break
                yield ModelPart(message_id=message_id, part=arrived.value)
        except Exception as error:
            streaming = False
            if not signal.aborted:
                # An adapter says that the request was never sent with `request_sent = False`.
                sent = getattr(error, "request_sent", None) is not False
                outcome = Failed(error=to_serializable_error(error), request_sent=sent)
        finally:
            if streaming and isinstance(parts, AsyncGenerator):
                # Closing starts now, as the consumer's `break` returns; a model whose cleanup
                # awaits is not waited for.
                _detach(asyncio.ensure_future(parts.aclose()))
                await asyncio.sleep(0)
        if outcome is None:
            outcome = ModelAborted() if signal.aborted else ModelEnded()
        yield outcome

    async def _pump(self) -> Source:
        """Run at most `max_parallel_tools` tool calls at a time, and yield outcomes as they settle.

        It runs those of every `RunTools` command, and yields their outcomes in the order they
        settled, even when several settle while the run is busy, so the core reads them in the
        order they drew their request ids (ADR 0020 §2). On abort it stops waiting, so a tool that
        ignores its signal cannot hold the run; late results are lost, as are those of a finished
        run.
        """
        ended = False
        try:
            while not ended:
                while self.waiting:
                    call, step = self.waiting.pop(0)
                    task = asyncio.ensure_future(self._run_tool(call, step))
                    task.add_done_callback(self.settled.append)
                    _detach(task)
                    self.running.append(task)
                    if len(self.running) >= self.setup.max_parallel_tools:
                        break
                waiter = asyncio.ensure_future(self.setup.signal.wait())
                try:
                    await asyncio.wait((*self.running, waiter), return_when=asyncio.FIRST_COMPLETED)
                finally:
                    waiter.cancel()
                outcome: LoopInput = Aborted()
                if self.setup.signal.aborted:
                    ended = True
                else:
                    # A task's callbacks run before `wait` returns, so it is queued by then.
                    done = self.settled.pop(0)
                    self.running.remove(done)
                    ended = not self.running and not self.waiting
                    outcome = done.result()
                if ended:
                    self.pumping = False
                yield outcome
        finally:
            self.pumping = False

    async def _run_tool(self, call: RunnableToolCall, step: int) -> LoopInput:
        usage: PartialUsage | None = None
        unsettled = True

        def settled(outcome: ToolOutcome) -> LoopInput:
            nonlocal unsettled
            unsettled = False
            used = outcome if usage is None else replace(outcome, usage=usage)
            return ToolSettled(index=call.index, outcome=used, begun=call.begun)

        def report(reported: PartialUsage) -> None:
            nonlocal usage
            if unsettled:
                usage = _summed(usage or PartialUsage(), reported)

        try:
            tool = self.tools.get(call.name)
            if tool is None:
                raise LugosError("tool_unknown", f"no tool named {call.name}")
            outcome = await self._execute(tool, call, step, report)
            return ToolChecked(call=call) if outcome is None else settled(outcome)
        except Exception as error:
            return settled(Threw(error=to_serializable_error(error)))

    async def _execute(
        self,
        tool: Tool[_Input],
        call: RunnableToolCall,
        step: int,
        report: Callable[[PartialUsage], None],
    ) -> ToolOutcome | None:
        ids = self.setup.ids
        # A call that may have run is neither validated nor executed: `transition` decides.
        if call.unknown:
            return UnknownOutcome(
                request_id=ids.next(), effect=tool.effect, idempotent=tool.idempotent
            )
        raw = call.input
        if tool.validate is None:
            assert _as_input(raw, tool)
            value_in = raw
        else:
            checked: Valid[_Input] | Invalid = await _settled(tool.validate(raw))
            if isinstance(checked, Invalid):
                return InvalidInput(issues=tuple(issue.message for issue in checked.issues))
            value_in = checked.value
        ctx = ToolContext(
            context=self.setup.context,
            signal=self.setup.signal,
            step=step,
            call_id=call.call_id,
            idempotency_key=call.key,
            answer=call.answer,
            carry=call.carry,
        )
        needs = tool.needs_approval
        asks = not call.approved and call.begun is None
        if asks and (
            tool.elicitation is not None
            or (needs if isinstance(needs, bool) else await _settled(needs(value_in, ctx)))
        ):
            elicitation = None if tool.elicitation is None else tool.elicitation(value_in)
            return ApprovalNeeded(
                request_id=ids.next(), effect=tool.effect, elicitation=elicitation
            )
        # A durable run saves the begin of a `write` or `external` call before it executes.
        if self.setup.durable is not None and tool.effect != "read" and call.begun is None:
            return None
        value = await _settled(tool.execute(value_in, replace(ctx, report_usage=report)))
        # A returned ask interrupts like a static elicitation; `after_tool` never sees it.
        if isinstance(value, ToolElicitation):
            form, carry = value.elicitation, value.carry
            sent = [form.message, form.requested_schema, None if carry is UNSET else carry]
            if not is_json_value(sent):
                raise TypeError("the tool asked with a form or a carry JSON cannot carry")
            return ApprovalNeeded(
                request_id=ids.next(), effect=tool.effect, elicitation=form, carry=carry
            )
        if isinstance(value, ToolError):
            return Coded(code=value.code, message=value.message)
        if isinstance(value, ToolContent):
            problem = parts_problem(value.content, "tool content")
            if problem is not None:
                raise TypeError(problem)
            return Attached(value=_to_json(value.output), content=tuple(value.content))
        return Returned(value=_to_json(value))


def _store_failed(error: SerializableError) -> Failed:
    """Return a conversation store's failure, as the run's error."""
    failed = SerializableError(name="LugosError", message=error.message, code="conversation_failed")
    return Failed(error=failed)


def _as_input(value: object, tool: Tool[_Input]) -> TypeGuard[_Input]:
    """Without `validate`, a tool takes the parsed input as it is, as the reference's does."""
    return True


async def _settled(value: "_T | Awaitable[_T]") -> _T:
    """Return the value itself, or what it settles with when it is awaitable."""
    if inspect.isawaitable(value):
        return await value
    return value


def _ask(
    middleware: Middleware, command: Consult, ctx: StepContext
) -> Decision | Awaitable[Decision] | None:
    match command:
        case ConsultBeforeModel():
            hook = middleware.before_model
            return None if hook is None else hook(ctx)
        case ConsultAfterModel(reply=reply):
            hook = middleware.after_model
            return None if hook is None else hook(ctx, reply)
        case ConsultBeforeTool(call=call):
            hook = middleware.before_tool
            return None if hook is None else hook(ctx, call)
        case ConsultAfterTool(call=call, result=result):
            hook = middleware.after_tool
            return None if hook is None else hook(ctx, call, result)


def _rewrite(
    middleware: Middleware, ctx: PrepareContext, request: PreparedRequest
) -> PreparedRequest | Awaitable[PreparedRequest] | None:
    hook = middleware.prepare_model
    return None if hook is None else hook(ctx, request)


def _summed(a: PartialUsage, b: PartialUsage) -> PartialUsage:
    """Sum two usage reports, estimated when either is.

    A count that is not a non-negative integer makes the sum -1, invalid.
    """

    def add(x: int | None, y: int | None) -> int | None:
        if y is None:
            return x
        both = (x or 0, y)
        valid = all(type(n) is int and n >= 0 for n in both)
        return sum(both) if valid else -1

    return PartialUsage(
        input_tokens=add(a.input_tokens, b.input_tokens),
        output_tokens=add(a.output_tokens, b.output_tokens),
        cached_input_tokens=add(a.cached_input_tokens, b.cached_input_tokens),
        cache_write_input_tokens=add(a.cache_write_input_tokens, b.cache_write_input_tokens),
        reasoning_tokens=add(a.reasoning_tokens, b.reasoning_tokens),
        estimated=True if b.estimated else a.estimated,
    )


def _to_json(value: object) -> JsonValue:
    """Return a tool's return value as JSON data."""
    if is_json_value(value):
        return value
    raise TypeError("the tool returned a value JSON cannot carry")
