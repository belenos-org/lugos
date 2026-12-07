# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/models/test/usage/fall-back-to-another-model.test.ts
"""Task: keep answering when your model provider is overloaded, by falling back to another model.

`fallback_model` moves to the next model only before the first part, and by default only when the
failure says a later attempt may succeed (`retryable` true).
"""

from collections.abc import Callable

from lugos.core import (
    UNSET,
    Budget,
    ErrorPart,
    FinishPart,
    FinishReason,
    LugosConfigError,
    ModelPort,
    ModelStreamPart,
    ReportedUsage,
    RunStarted,
    TextDeltaPart,
    Usage,
    define_agent,
)
from lugos.models import fallback_model
from lugos.testing import OfflineAsyncTestCase, fake_model


class ProviderError(Exception):
    """A failure as a provider adapter reports it: `retryable` says a later attempt may succeed."""

    def __init__(self, message: str, *, retryable: bool) -> None:
        """Keep the message and `retryable`."""
        super().__init__(message)
        self.retryable = retryable


def failure_part(message: str, retryable: bool) -> ErrorPart:
    """Return the error part of a failed model call."""
    return ErrorPart(error=ProviderError(message, retryable=retryable))


ANSWER: list[ModelStreamPart] = [
    TextDeltaPart(delta="Your order has shipped."),
    FinishPart(
        finish_reason=FinishReason(unified="stop"),
        usage=ReportedUsage(input_tokens=40, output_tokens=6),
    ),
]


class FallBackToAnotherModelTest(OfflineAsyncTestCase):
    """fall back to another model"""

    async def test_backup_answers(self) -> None:
        """given a primary model that answers overloaded before its first part, when an agent runs
        on fallbackModel([primary, backup]), then the backup answers, onFallBack names the
        primary, and the run still reports the primary id
        """
        primary = fake_model([[failure_part("overloaded", True)]], id="main:large")
        backup = fake_model([ANSWER], id="backup:small")
        switches: list[str] = []
        model = fallback_model(
            [primary, backup],
            on_fall_back=lambda error, failed: switches.append(f"{failed.id}: {error}"),
        )
        agent = define_agent(name="support", model=model, budget=Budget(max_steps=2))

        run = agent.run("Where is my order?")
        started = [event.model async for event in run if isinstance(event, RunStarted)]
        result = await run.result

        self.assertEqual(result.output, "Your order has shipped.")
        self.assertEqual(switches, ["main:large: overloaded"])
        # The id is the first port's, so traces and per-run checks stay stable; on_fall_back is how
        # the application learns which model answered.
        self.assertEqual(model.id, "main:large")
        self.assertEqual(started, ["main:large"])
        # The failed attempt reported no usage: the run is charged for the backup's reply only.
        self.assertEqual(result.usage, Usage(input_tokens=40, output_tokens=6))

    async def test_permanent(self) -> None:
        """given a permanent failure (retryable: false, such as invalid credentials), when the agent
        runs, then it does not fall back by default and the run ends with the error; a
        shouldFallBack of your own can choose otherwise
        """
        unauthorized = failure_part("unauthorized", False)
        by_default = fallback_model(
            [
                fake_model([[unauthorized]], id="main:large"),
                fake_model([ANSWER], id="backup:small"),
            ]
        )
        failed = (
            await define_agent(name="support", model=by_default, budget=Budget(max_steps=1))
            .run("Where is my order?")
            .result
        )
        self.assertIs(failed.output, UNSET)
        self.assertEqual(failed.error and failed.error.message, "unauthorized")

        any_failure = fallback_model(
            [
                fake_model([[unauthorized]], id="main:large"),
                fake_model([ANSWER], id="backup:small"),
            ],
            should_fall_back=lambda _error: True,
        )
        answered = (
            await define_agent(name="support", model=any_failure, budget=Budget(max_steps=1))
            .run("Where is my order?")
            .result
        )
        self.assertEqual(answered.output, "Your order has shipped.")

    def test_no_port(self) -> None:
        """given no port, when fallbackModel is built, then it throws LugosConfigError; its options
        are typed
        """
        with self.assertRaises(LugosConfigError):
            fallback_model([])

        # The options are keyword arguments; pyright checks these types in py-check.
        def should_fall_back(error: object) -> bool:
            return getattr(error, "retryable", False) is True

        def on_fall_back(_error: object, _port: ModelPort) -> None:
            return

        typed: tuple[Callable[[object], bool], Callable[[object, ModelPort], None]]
        typed = (should_fall_back, on_fall_back)
        model: ModelPort = fallback_model(
            [fake_model([ANSWER])], should_fall_back=typed[0], on_fall_back=typed[1]
        )
        self.assertEqual(model.id, "fake:model")
