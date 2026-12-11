# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""A bounded tool leaves no follower on a long-lived signal once its tool calls end (review
2026-12-11, SDK-02).
"""

import gc
import inspect

from lugos.core import AbortController, AbortSignal, JsonValue, ToolContext
from lugos.testing import OfflineAsyncTestCase
from lugos.tools import define_tool

from ..support.agents import ANY_OBJECT

CALLS = 1_000


def never_fires(_ms: float) -> AbortSignal:
    """Return a timeout signal that never fires."""
    return AbortController().signal


def followers(signal: AbortSignal) -> int:
    """Count the combined signals `signal` still holds."""
    gc.collect()
    return len(vars(signal)["_followers"])


class AbortFollowersTest(OfflineAsyncTestCase):
    """A bounded tool leaves no follower on a long-lived signal."""

    async def test_tool_calls(self) -> None:
        """given a tool with timeoutMs and one long-lived signal given to 1,000 tool calls, when
        they end, then it holds 0 followers
        """
        shutdown = AbortController()

        def lookup(_input: JsonValue, _ctx: ToolContext) -> object:
            return {"status": "shipped"}

        tool = define_tool(
            name="lookup",
            description="Looks up an order.",
            input=ANY_OBJECT,
            effect="read",
            execute=lookup,
            timeout_ms=1_000,
            timeout_signal=never_fires,
        )

        for call in range(CALLS):
            ctx = ToolContext(
                context=None,
                signal=shutdown.signal,
                step=1,
                call_id=f"call-{call}",
                idempotency_key=f"run-1:1:{call}",
            )
            returned = tool.execute({}, ctx)
            value = await returned if inspect.isawaitable(returned) else returned
            self.assertEqual(value, {"status": "shipped"})

        self.assertEqual(followers(shutdown.signal), 0)
