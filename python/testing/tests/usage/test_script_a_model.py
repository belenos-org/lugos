# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/usage/script-a-model.test.ts
"""Task: script the model of an agent with fake_model, and check what each model call was sent.

This page shows the port itself (turns in order, the recorded requests, the error past the script,
and abort), then an agent run over a script.
"""

from collections.abc import AsyncIterator

from lugos.core import (
    AbortController,
    AbortError,
    AbortSignal,
    AssistantMessage,
    Budget,
    FinishPart,
    FinishReason,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    ProviderDataPart,
    ReportedUsage,
    RunFailed,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolCall,
    UserMessage,
    define_agent,
)
from lugos.testing import (
    FakeModel,
    OfflineAsyncTestCase,
    Turn,
    fake_model,
    fixed_clock,
    sequential_ids,
)


def request(text: str) -> ModelRequest:
    """Return a model call as an agent sends it: the user's text, no tools, text out."""
    return ModelRequest(messages=(UserMessage(content=(TextPart(text=text),)),))


def signal() -> AbortSignal:
    """Return a signal that never fires."""
    return AbortController().signal


async def collect(stream: AsyncIterator[ModelStreamPart]) -> list[ModelStreamPart]:
    """Return every part of a stream."""
    return [part async for part in stream]


class ScriptAModelTest(OfflineAsyncTestCase):
    """Script a model with fake_model."""

    async def test_script(self) -> None:
        """FR-K1: given fakeModel(script), fixedClock and sequentialIds, when they are used past
        the script, then scripted turns, times and ids are deterministic and the extra model call
        throws
        """
        first: Turn = (
            TextDeltaPart(delta="hello"),
            FinishPart(
                finish_reason=FinishReason(unified="stop"), usage=ReportedUsage(output_tokens=1)
            ),
        )
        # A turn is given as is, even an incomplete tool-call input: fake_model never repairs it.
        second: Turn = (
            ToolCall(call_id="c1", name="search", input='{"q":'),
            FinishPart(finish_reason=FinishReason(unified="tool-calls")),
        )
        model = fake_model([first, second])
        clock = fixed_clock(1_000, 250)
        ids = sequential_ids("run-")

        one = request("one")
        self.assertEqual(await collect(model.stream(one, signal())), list(first))
        self.assertEqual(await collect(model.stream(request("two"), signal())), list(second))
        # The model call past the script raises at once, naming the model call and the script's
        # length.
        with self.assertRaises(RuntimeError) as raised:
            model.stream(request("three"), signal())
        self.assertEqual(
            str(raised.exception), "fakeModel: model call 3 has no scripted turn (the script has 2)"
        )
        # Every request is kept, the very object received, in order, the failed one included.
        self.assertIs(model.requests[0], one)
        self.assertEqual(
            [sent.messages for sent in model.requests],
            [request(text).messages for text in ("one", "two", "three")],
        )
        self.assertEqual([clock.now(), clock.now(), clock.now()], [1_000, 1_250, 1_500])
        self.assertEqual([ids.next(), ids.next(), ids.next()], ["run-1", "run-2", "run-3"])

    async def test_abort(self) -> None:
        """given a model call whose signal is aborted, before it or while it streams, when the
        stream is iterated, then it rejects with the signal reason itself and yields nothing more
        """
        turn: Turn = (
            TextDeltaPart(delta="a"),
            TextDeltaPart(delta="b"),
            FinishPart(finish_reason=FinishReason(unified="stop")),
        )
        before = AbortController()
        before.abort()
        with self.assertRaises(AbortError) as raised:
            await collect(fake_model([turn]).stream(request("hi"), before.signal))
        self.assertIs(raised.exception, before.signal.reason)

        during = AbortController()
        reason = RuntimeError("the user left")
        seen: list[ModelStreamPart] = []
        with self.assertRaises(RuntimeError) as left:
            async for part in fake_model([turn]).stream(request("hi"), during.signal):
                seen.append(part)
                during.abort(reason)
        self.assertIs(left.exception, reason)
        self.assertEqual(seen, [turn[0]])

    async def test_id(self) -> None:
        """given fakeModel without an id, when it is created, then it is a ModelPort with the id
        fake:model, whose recorded requests the test cannot change
        """
        model = fake_model([])
        self.assertEqual(model.id, "fake:model")
        self.assertEqual(fake_model([], id="acme:small").id, "acme:small")
        self.assertEqual(model.requests, ())

        self.assertIsInstance(model, FakeModel)
        port: ModelPort = model
        self.assertEqual(port.id, "fake:model")
        # The recorded requests are a copy: changing it changes nothing.
        scripted = fake_model([(TextDeltaPart(delta="hi"),)])
        scripted.stream(request("hi"), signal())
        copy = list(scripted.requests)
        copy.append(request("forged"))
        self.assertEqual(len(scripted.requests), 1)
        self.assertNotIsInstance(scripted.requests, list)

    async def test_thinks_first(self) -> None:
        """given a first turn that thinks before its tool call, when an agent runs the script, then
        the next model call carries the provider-data part first in the assistant message
        """
        thinking = ProviderDataPart(source="f/p", data={"sig": "x"})
        model = fake_model(
            [
                (
                    thinking,
                    TextDeltaPart(delta="Looking."),
                    ToolCall(call_id="c1", name="look", input="{}"),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ),
                (
                    TextDeltaPart(delta="Done."),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ),
            ]
        )
        look = Tool[object](
            name="look",
            description="Looks.",
            input_schema={"type": "object"},
            effect="read",
            execute=lambda _input, _ctx: "seen",
        )
        agent = define_agent(
            name="reader",
            model=model,
            tools=[look],
            budget=Budget(max_steps=2),
            clock=fixed_clock(0),
            ids=sequential_ids(),
        )

        result = await agent.run("Look.").result
        self.assertEqual((result.stop_reason, result.output), ("end", "Done."))
        self.assertEqual(len(model.requests), 2)
        self.assertEqual(
            model.requests[1].messages[1],
            AssistantMessage(
                content=(
                    thinking,
                    TextPart(text="Looking."),
                    ToolCall(call_id="c1", name="look", input="{}"),
                )
            ),
        )

    async def test_script_too_short(self) -> None:
        """given an agent whose script is too short or whose turn has no finish part, when it
        runs, then the run ends with run.error: the fakeModel message, or the code
        model_incomplete
        """
        # A run that needs more model calls than scripted is a finding, not a flaky test.
        short = define_agent(name="short", model=fake_model([]), budget=Budget(max_steps=2))
        run = short.run("Hi")
        events = [event async for event in run]
        self.assertIsInstance(events[-1], RunFailed)
        error = (await run.result).error
        assert error is not None
        # The name is Python's (divergence D-1); the message is the reference's.
        self.assertEqual(
            error.message, "fakeModel: model call 1 has no scripted turn (the script has 0)"
        )

        # fake_model plays a faulty model on purpose: a reply without a finish part is incomplete.
        faulty = define_agent(
            name="faulty",
            model=fake_model([(TextDeltaPart(delta="Half an ans"),)]),
            budget=Budget(max_steps=2),
        )
        failed = (await faulty.run("Hi").result).error
        assert failed is not None
        self.assertEqual((failed.name, failed.code), ("LugosError", "model_incomplete"))
