# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/tools/test/usage/retry-an-idempotent-tool.test.ts
"""Retry an idempotent tool.

Task: run an idempotent tool again after a transient failure, with the same idempotency key, so
that the service it calls deduplicates the attempts. Only a tool declared idempotent is retried;
the delays, and their jitter, are the application's policy.
"""

from dataclasses import replace

from lugos.core import (
    AbortSignal,
    Budget,
    JsonValue,
    LugosConfigError,
    ToolContext,
    ToolError,
    ToolResult,
    ToolResultReported,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model
from lugos.tools import RetryPolicy, define_tool, retrying

from ..support.agents import ANY_OBJECT, call_turn, text_turn


class RetryAnIdempotentToolTest(OfflineAsyncTestCase):
    """Retry an idempotent tool."""

    async def test_retry(self) -> None:
        """FR-RES21: given an idempotent tool whose service is busy once, wrapped by retrying with
        a policy of two retries, when the model calls it, then the second attempt reaches the
        model, both attempts carry the same idempotency key, and a tool that is not idempotent is
        returned unchanged
        """
        keys: list[str] = []

        def reserve_book(input: JsonValue, ctx: ToolContext) -> object:
            keys.append(ctx.idempotency_key)
            if len(keys) == 1:
                return ToolError(code="tool_failed", message="The reservation service is busy.")
            assert isinstance(input, dict)
            return {"bookId": input["bookId"], "reserved": True}

        reserve = define_tool(
            name="reserve_book",
            description="Reserve a book for a member.",
            input=ANY_OBJECT,
            effect="external",
            # The reservation service deduplicates by key: a second attempt has no further effect.
            idempotent=True,
            execute=reserve_book,
        )
        waits: list[float] = []

        async def sleep(ms: float, _signal: AbortSignal) -> None:
            waits.append(ms)

        policy = RetryPolicy(
            max_retries=2,
            # An application adds its own jitter here; lugos reads no randomness.
            delay_ms=lambda attempt: 250 * 2 ** (attempt - 1),
            # Omit sleep to wait on a timer that stops when the run is aborted.
            sleep=sleep,
        )
        model = fake_model(
            [
                call_turn([("call-1", "reserve_book", '{"bookId":"b-7"}')]),
                text_turn("Your book is reserved."),
            ]
        )
        agent = define_agent(
            name="library",
            model=model,
            tools=[retrying(reserve, policy)],
            budget=Budget(max_steps=3),
        )

        results: list[ToolResult] = []
        async for event in agent.run("Reserve b-7 for me."):
            if isinstance(event, ToolResultReported):
                results.append(event.result)

        self.assertEqual(
            results,
            [
                ToolResult(
                    call_id="call-1",
                    name="reserve_book",
                    kind="value",
                    output={"bookId": "b-7", "reserved": True},
                )
            ],
        )
        self.assertEqual(len(keys), 2)
        self.assertEqual(keys[1], keys[0])
        self.assertEqual(waits, [250])

        # A tool that is not declared idempotent is never retried: retrying returns it unchanged.
        notify = define_tool(
            name="notify_member",
            description="Tell a member their book is ready.",
            input=ANY_OBJECT,
            effect="external",
            execute=lambda input, _ctx: f"notified {input}",
        )
        self.assertIs(retrying(notify, policy), notify)
        # A policy whose max_retries is not an integer of at least 0 is refused at once.
        with self.assertRaises(LugosConfigError):
            retrying(reserve, replace(policy, max_retries=-1))
