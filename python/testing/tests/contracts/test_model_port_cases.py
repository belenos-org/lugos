# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/contracts/model-port-cases.test.ts
"""The cases of model_port_contract, each checked against ports that break its rule.

Each case fails on the violation it names, and only on it. These guard the contract suite itself;
how an adapter author uses it is in tests/usage/test_check_a_model_port_with_the_contract.py.
"""

from collections.abc import AsyncIterator, Callable, Sequence

from lugos.core import (
    AbortSignal,
    ErrorPart,
    FinishPart,
    FinishReason,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    ProviderDataPart,
    TextDeltaPart,
    ToolCall,
)
from lugos.testing import (
    ModelPortScenario,
    OfflineAsyncTestCase,
    fake_model,
    model_port_contract,
    model_port_scenarios,
)

ORDERING = "its last part is its only finish or error part"
TOOL_CALL = "whose input is a string"
ABORT = "iteration rejects with that reason"
ID = "provider:model"

MakePort = Callable[[ModelPortScenario], ModelPort]
Edit = Callable[[Sequence[ModelStreamPart]], list[ModelStreamPart]]


async def failures(make_port: MakePort, fragment: str) -> list[str]:
    """Return the failure messages of the cases whose name contains `fragment`."""
    cases = [case for case in model_port_contract(make_port) if fragment in case.name]
    assert cases, fragment
    messages: list[str] = []
    for case in cases:
        try:
            await case.run()
        except AssertionError as error:
            messages.append(str(error))
    return messages


def scripted(edit: Edit, id: str = "fake:model") -> MakePort:
    """Return ports that answer each scenario with its reply, edited."""
    return lambda scenario: fake_model([edit(scenario.reply)], id=id)


def same(reply: Sequence[ModelStreamPart]) -> list[ModelStreamPart]:
    """Return the reply unchanged."""
    return list(reply)


FINISH = FinishPart(finish_reason=FinishReason(unified="stop"))


class Port:
    """A port whose stream is the given async generator function."""

    id = "p:m"

    def __init__(
        self, stream: Callable[[ModelRequest, AbortSignal], AsyncIterator[ModelStreamPart]]
    ) -> None:
        """Keep the stream function."""
        self._stream = stream

    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Stream through the given function."""
        return self._stream(request, signal)


async def _ignores_the_signal(
    _request: ModelRequest, _signal: AbortSignal
) -> AsyncIterator[ModelStreamPart]:
    yield TextDeltaPart(delta="x")
    yield FINISH


async def _wraps_the_reason(
    _request: ModelRequest, signal: AbortSignal
) -> AsyncIterator[ModelStreamPart]:
    if signal.aborted:
        raise RuntimeError("wrapped") from signal.reason
    yield FINISH


async def _rejects_after_a_text_delta(
    _request: ModelRequest, signal: AbortSignal
) -> AsyncIterator[ModelStreamPart]:
    yield TextDeltaPart(delta="x")
    signal.throw_if_aborted()
    yield FINISH


async def _provider_data_first(
    _request: ModelRequest, signal: AbortSignal
) -> AsyncIterator[ModelStreamPart]:
    yield ProviderDataPart(source="p/p", data={"sig": "x"})
    signal.throw_if_aborted()
    yield FINISH


class ModelPortContractTest(OfflineAsyncTestCase):
    """model_port_contract."""

    def test_names(self) -> None:
        """names each case once"""
        names = [case.name for case in model_port_contract(scripted(same))]
        self.assertEqual(len(set(names)), len(names))

    async def test_error_terminal(self) -> None:
        """accepts an error part as the terminal part"""

        def ends_with_error(reply: Sequence[ModelStreamPart]) -> list[ModelStreamPart]:
            return [
                *(p for p in reply if not isinstance(p, FinishPart)),
                ErrorPart(error="overloaded"),
            ]

        self.assertEqual(await failures(scripted(ends_with_error), ORDERING), [])

    async def test_ordering_failures(self) -> None:
        """fails the ordering case on %s"""
        edits: dict[str, Edit] = {
            "no terminal part": lambda reply: [p for p in reply if not isinstance(p, FinishPart)],
            "two finish parts": lambda reply: [*reply, FINISH],
            "a finish then an error part": lambda reply: [*reply, ErrorPart(error="x")],
        }
        for name, edit in edits.items():
            with self.subTest(name):
                messages = await failures(scripted(edit), ORDERING)
                self.assertEqual(len(messages), len(model_port_scenarios))
                for message in messages:
                    self.assertRegex(message, "finish or error")

    async def test_no_tool_call(self) -> None:
        """fails the tool-call case when the tool-call scenario yields no tool-call part"""

        def no_tool_call(reply: Sequence[ModelStreamPart]) -> list[ModelStreamPart]:
            return [p for p in reply if not isinstance(p, ToolCall)]

        messages = await failures(scripted(no_tool_call), TOOL_CALL)
        self.assertEqual(len(messages), 1)
        self.assertRegex(messages[0], "no tool-call part")

    async def test_abort_before_any_part(self) -> None:
        """passes the abort case for a port that rejects with the reason before any part"""
        self.assertEqual(await failures(scripted(same), ABORT), [])

    async def test_abort_after_provider_data(self) -> None:
        """passes the abort case for a port that yields a provider-data part before the reason"""
        self.assertEqual(await failures(lambda _: Port(_provider_data_first), ABORT), [])

    async def test_abort_failures(self) -> None:
        """fails the abort case for a port that %s"""
        ports = {
            "ignores the signal": _ignores_the_signal,
            "wraps the reason": _wraps_the_reason,
            "rejects with the reason after a text-delta": _rejects_after_a_text_delta,
        }
        for name, stream in ports.items():
            with self.subTest(name):
                self.assertEqual(len(await failures(lambda _, s=stream: Port(s), ABORT)), 1)

    async def test_id_failures(self) -> None:
        """fails the id case for the id %j"""
        for id in ("", "model", ":model", "provider:", "my provider:model"):
            with self.subTest(id):
                self.assertEqual(len(await failures(scripted(same, id), ID)), 1)

    async def test_id_accepted(self) -> None:
        """accepts the id %j"""
        for id in ("openai-compatible:gpt-4o-mini", "local:llama3:8b"):
            with self.subTest(id):
                self.assertEqual(await failures(scripted(same, id), ID), [])
