# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/models/test/usage/replay-a-cached-reply.test.ts
"""Task: answer a repeated question from your own cache instead of paying for another model call.

`cached_model` stores only complete replies, in a cache of yours, and replays them at zero usage.
"""

import asyncio
from collections.abc import Sequence

from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    TextDeltaPart,
    Usage,
    define_agent,
    json_text,
    message_to_json,
)
from lugos.models import ModelCache, cached_model
from lugos.testing import OfflineAsyncTestCase, fake_model

ANSWER: list[ModelStreamPart] = [
    TextDeltaPart(delta="We open at 9."),
    FinishPart(
        finish_reason=FinishReason(unified="stop"),
        usage=ReportedUsage(input_tokens=40, output_tokens=5),
    ),
]


class DictCache:
    """Your store: a dict here, a key-value service in production, with your own lifetime."""

    def __init__(self) -> None:
        """Start empty."""
        self.entries: dict[str, Sequence[ModelStreamPart]] = {}

    async def get(self, key: str) -> Sequence[ModelStreamPart] | None:
        """Return the reply stored under `key`, if any."""
        return self.entries.get(key)

    async def set(self, key: str, parts: Sequence[ModelStreamPart]) -> None:
        """Store a complete reply."""
        self.entries[key] = parts


class DownCache:
    """A store that cannot be reached."""

    async def get(self, key: str) -> Sequence[ModelStreamPart] | None:
        """Fail."""
        raise ConnectionError("store unreachable")

    async def set(self, key: str, parts: Sequence[ModelStreamPart]) -> None:
        """Fail."""
        raise ConnectionError("store unreachable")


def tenant_key(request: ModelRequest) -> str:
    """Put in the key whatever changes the answer and is not in the request: here, the tenant."""
    return "tenant-a:" + json_text([message_to_json(message) for message in request.messages])


class ReplayACachedReplyTest(OfflineAsyncTestCase):
    """replay a cached reply"""

    async def test_replays(self) -> None:
        """given cachedModel over a model and a store of your own, when the same question is asked
        twice, then the model is called once and the second run replays the reply at zero usage
        """
        cache: ModelCache = DictCache()
        provider = fake_model([ANSWER], id="host:large")
        model = cached_model(provider, cache)
        agent = define_agent(name="faq", model=model, budget=Budget(max_steps=1))

        first = await agent.run("When do you open?").result
        await asyncio.sleep(0)  # the write is started, not awaited
        second = await agent.run("When do you open?").result

        self.assertEqual(first.output, "We open at 9.")
        self.assertEqual(second.output, "We open at 9.")
        self.assertEqual(len(provider.requests), 1)
        self.assertEqual(first.usage, Usage(input_tokens=40, output_tokens=5))
        self.assertEqual(second.usage, Usage(input_tokens=0, output_tokens=0))
        self.assertEqual(model.id, "host:large")

    async def test_store_down(self) -> None:
        """given a store that is down and a key scoped by tenant, when a question is asked, then the
        model still answers and onError receives the store failure
        """
        failures: list[str] = []
        model: ModelPort = cached_model(
            fake_model([ANSWER], id="host:large"),
            DownCache(),
            key=tenant_key,
            on_error=lambda error: failures.append(str(error)),
        )
        agent = define_agent(name="faq", model=model, budget=Budget(max_steps=1))

        result = await agent.run("When do you open?").result
        for _ in range(3):
            await asyncio.sleep(0)  # the write is not awaited

        self.assertEqual(result.output, "We open at 9.")
        self.assertEqual(failures, ["store unreachable", "store unreachable"])
