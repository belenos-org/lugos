# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/endpoints/caller-identity.test.ts
"""FR-ID3: two concurrent runs of one agent, each with a per-run model of its own caller identity.

A scripted chat endpoint answers a tool call first and text once the tool result is in the
history, and keeps each request.
"""

import asyncio
import json
from collections.abc import Sequence
from typing import Literal

from lugos.core import (
    AgentEvent,
    Budget,
    HttpRequest,
    JournalEntry,
    JsonValue,
    ModelPort,
    RunHandle,
    Save,
    SaveState,
    Tool,
    define_agent,
    event_to_json,
    result_to_json,
    run_state_to_json,
)
from lugos.provider_http import http_provider
from lugos.testing import OfflineAsyncTestCase, fixed_clock, sequential_ids

from ..support.credentials import Endpoint, stream_of

TOOL_CALL_STREAM = stream_of(
    {
        "choices": [
            {
                "index": 0,
                "delta": {
                    "tool_calls": [
                        {
                            "index": 0,
                            "id": "call_1",
                            "type": "function",
                            "function": {"name": "lookup", "arguments": "{}"},
                        }
                    ]
                },
                "finish_reason": None,
            }
        ]
    },
    {"choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}]},
    "[DONE]",
)
TEXT_STREAM = stream_of(
    {"choices": [{"index": 0, "delta": {"content": "Done."}, "finish_reason": None}]},
    {"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]},
    "[DONE]",
)


def answer(request: HttpRequest) -> str:
    """Return a tool call until the history holds a tool result, then text."""
    messages = json.loads(request.body)["messages"]
    answered = any(message["role"] == "tool" for message in messages)
    return TEXT_STREAM if answered else TOOL_CALL_STREAM


class Saves:
    """A save port that keeps every save a durable run makes."""

    def __init__(self) -> None:
        """Start with no save."""
        self.saves: list[Save] = []

    @property
    def journal(self) -> Sequence[JournalEntry]:
        """Return an empty journal: the run is new."""
        return ()

    async def save(self, save: Save) -> Literal["ok", "lost"]:
        """Keep the save."""
        self.saves.append(save)
        return "ok"


async def events_of(run: RunHandle) -> list[AgentEvent]:
    """Return every event of a run."""
    return [event async for event in run]


class CallerIdentityTest(OfflineAsyncTestCase):
    """FR-ID3 caller identity per run."""

    async def test_identity_per_run(self) -> None:
        """FR-ID3: given one provider and two concurrent runs with per-run models whose headers and
        body carry u1 and u2, when both run to the end, then every request of the first run
        carries only u1, every request of the second only u2, and no event, RunResult or
        serialized state holds either
        """
        endpoint = Endpoint(answer=answer)
        provider = http_provider(
            base_url="https://h.example.invalid/v1", name="p", transport=endpoint
        )
        lookup = Tool[JsonValue](
            name="lookup",
            description="Looks something up.",
            input_schema={"type": "object"},
            effect="read",
            execute=lambda _input, _ctx: "found",
        )
        agent = define_agent(
            name="a",
            model=provider.chat("m"),
            tools=[lookup],
            budget=Budget(max_steps=3),
            clock=fixed_clock(0),
            ids=sequential_ids(),
        )

        def as_user(user: str) -> ModelPort:
            return provider.chat("m", headers={"x-user": user}, body={"safety_identifier": user})

        ports = (Saves(), Saves())
        first = agent.run("First question.", model=as_user("u1"), durable=ports[0])
        second = agent.run("Second question.", model=as_user("u2"), durable=ports[1])
        first_events, second_events = await asyncio.gather(events_of(first), events_of(second))
        results = [await first.result, await second.result]
        for result in results:
            self.assertEqual((result.stop_reason, result.output), ("end", "Done."))

        self.assertEqual(len(endpoint.sent), 4)
        for question, own, other in (
            ("First question.", "u1", "u2"),
            ("Second question.", "u2", "u1"),
        ):
            requests = [sent for sent in endpoint.sent if question in sent.text]
            self.assertEqual(len(requests), 2)
            for sent in requests:
                self.assertEqual(sent.headers.get("x-user"), own)
                self.assertEqual(sent.field("safety_identifier"), own)
                self.assertNotIn(other, sent.text)
                self.assertNotIn(other, "\n".join(sent.headers.values()))

        states = [
            save.state for port in ports for save in port.saves if isinstance(save, SaveState)
        ]
        self.assertGreater(len(states), 0)
        serialized = json.dumps(
            [
                [event_to_json(event) for event in [*first_events, *second_events]],
                [result_to_json(result) for result in results],
                [run_state_to_json(state) for state in states],
            ]
        )
        self.assertNotIn("u1", serialized)
        self.assertNotIn("u2", serialized)
