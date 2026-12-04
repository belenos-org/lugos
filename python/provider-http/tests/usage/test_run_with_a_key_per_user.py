# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/usage/run-with-a-key-per-user.test.ts
"""Run with a key per user.

User task: let each end user bring their own key, or tell the endpoint which end user a model call
is for, in a shared agent. Build a model for the run with the same model id and that user's
credentials or body fields, and pass it as the run's `model`: they live only in your closure and
never reach events, results or run state.
Guide: the package README, "Body fields and caller identity".
"""

import asyncio
import json
from collections.abc import Mapping

from lugos.core import (
    AbortSignal,
    AgentEvent,
    Budget,
    JsonValue,
    LugosConfigError,
    ModelPort,
    RunHandle,
    define_agent,
    event_to_json,
    result_to_json,
)
from lugos.provider_http import HttpProvider, http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.credentials import Endpoint, stream_of

BASE_URL = "https://inference.example.com/v1"
DONE = stream_of(
    {"choices": [{"index": 0, "delta": {"content": "Done."}, "finish_reason": "stop"}]}, "[DONE]"
)

# Your per-user stores. Fake values: the test checks they never leak.
KEYS = {"user-1": "sentinel-key-of-user-1", "user-2": "sentinel-key-of-user-2"}


def hash_of(user_id: str) -> str:
    """Return a user's hashed id."""
    return f"hash-of-{user_id}"


def endpoint() -> Endpoint:
    """Return an endpoint that answers "Done." and records each request."""
    return Endpoint(answer=lambda _request: DONE)


async def events_of(run: RunHandle) -> list[AgentEvent]:
    """Return every event of a run."""
    return [event async for event in run]


class RunWithAKeyPerUserTest(OfflineAsyncTestCase):
    """Run with a key per user."""

    async def test_key_per_user(self) -> None:
        """given one agent and two concurrent runs with per-run models carrying each user’s key,
        when both run, then each request carries its user’s key over the application key, and no
        key appears in any event or result
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        sent = endpoint()
        provider = http_provider(
            base_url=BASE_URL, api_key=lambda _signal: "application-key", transport=sent
        )
        agent = define_agent(
            name="assistant", model=provider.chat("support-model"), budget=Budget(max_steps=2)
        )

        def for_user(user_id: str, question: str) -> RunHandle:
            async def key(_signal: AbortSignal) -> str:
                return KEYS.get(user_id, "")

            return agent.run(question, model=provider.chat("support-model", api_key=key))

        first = for_user("user-1", "First question")
        second = for_user("user-2", "Second question")
        events = await asyncio.gather(events_of(first), events_of(second))
        results = [await first.result, await second.result]

        self.assertEqual([result.output for result in results], ["Done.", "Done."])

        def key_for(question: str) -> list[str | None]:
            return [
                each.headers.get("authorization") for each in sent.sent if question in each.text
            ]

        self.assertEqual(key_for("First question"), ["Bearer sentinel-key-of-user-1"])
        self.assertEqual(key_for("Second question"), ["Bearer sentinel-key-of-user-2"])
        written = json.dumps(
            [
                [event_to_json(event) for run in events for event in run],
                [result_to_json(result) for result in results],
            ]
        )
        self.assertNotIn("sentinel", written)

    async def test_identity_per_run(self) -> None:
        """given a per-run model whose headers and body carry the user’s hashed id, when the run
        makes its model call, then the provider’s body fields are kept, the run’s own win, and the
        next run carries its own id only
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        sent = endpoint()
        provider = http_provider(
            base_url=BASE_URL,
            body={"metadata": {"app": "support-desk"}, "safety_identifier": "application"},
            transport=sent,
        )
        agent = define_agent(name="desk", model=provider.chat("m"), budget=Budget(max_steps=2))

        def identity_of(user_id: str) -> ModelPort:
            def body(_signal: AbortSignal) -> Mapping[str, JsonValue]:
                return {"safety_identifier": hash_of(user_id)}

            return provider.chat("m", headers={"x-end-user": hash_of(user_id)}, body=body)

        await agent.run("Hi", model=identity_of("user-1")).result
        await agent.run("Hi", model=identity_of("user-2")).result

        self.assertEqual(
            [each.headers.get("x-end-user") for each in sent.sent],
            ["hash-of-user-1", "hash-of-user-2"],
        )
        self.assertEqual(
            [(each.field("metadata"), each.field("safety_identifier")) for each in sent.sent],
            [
                ({"app": "support-desk"}, "hash-of-user-1"),
                ({"app": "support-desk"}, "hash-of-user-2"),
            ],
        )

    def test_other_id(self) -> None:
        """given a per-run model with another id than the agent’s, when the run starts, then it
        throws LugosConfigError
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        provider: HttpProvider = http_provider(base_url=BASE_URL)
        agent = define_agent(
            name="assistant", model=provider.chat("support-model"), budget=Budget(max_steps=2)
        )
        other = http_provider(base_url=BASE_URL, name="other")

        with self.assertRaises(LugosConfigError):
            agent.run("Hi", model=other.chat("support-model"))
