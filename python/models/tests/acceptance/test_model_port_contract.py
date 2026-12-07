# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/models/test/acceptance/model-port-contract.test.ts
"""FR-RES12 (ADR 0015, section 7): each combinator passes model_port_contract.

Its ports are built around `fake_model([scenario.reply])`.
"""

from collections.abc import Callable

from lugos.core import AbortSignal, ErrorPart, ModelPort, ModelRequest
from lugos.models import RateLimiter, cached_model, fallback_model, rate_limited, routed_model
from lugos.testing import ModelPortScenario, OfflineAsyncTestCase, fake_model, model_port_contract

from ..support.ports import MemoryCache


async def checked(_request: ModelRequest, signal: AbortSignal) -> None:
    """Acquire at once, unless the signal has fired."""
    signal.throw_if_aborted()


class ModelPortContractTest(OfflineAsyncTestCase):
    """FR-RES12: modelPortContract on the combinators."""

    async def test_combinators(self) -> None:
        """FR-RES12: given fallbackModel whose first port fails with a retryable error part,
        routedModel, cachedModel with an empty cache, cachedModel with a cache pre-filled by a
        first pass, and rateLimited, each around fakeModel([scenario.reply]), when
        modelPortContract runs, then every case passes for each of the five
        """
        failures: list[str] = []
        # A first pass through cached_model fills the cache; the second serves every case from it,
        # over a port with no scripted turn, so that a miss fails.
        prefilled = MemoryCache()
        for case in model_port_contract(
            lambda scenario: cached_model(fake_model([scenario.reply]), prefilled)
        ):
            try:
                await case.run()
            except Exception:
                pass  # the abort case fills nothing; the others fill the cache

        def routed(scenario: ModelPortScenario) -> ModelPort:
            inner = fake_model([scenario.reply])
            return routed_model(lambda _request: inner, id="router:default")

        ports: dict[str, Callable[[ModelPortScenario], ModelPort]] = {
            "fallbackModel": lambda scenario: fallback_model(
                [
                    fake_model(
                        [[ErrorPart(error={"retryable": True}, request_sent=True)]],
                        id="primary:model",
                    ),
                    fake_model([scenario.reply], id="secondary:model"),
                ]
            ),
            "routedModel": routed,
            "cachedModel, empty cache": lambda scenario: cached_model(
                fake_model([scenario.reply]), MemoryCache()
            ),
            "cachedModel, pre-filled cache": lambda _scenario: cached_model(
                fake_model([]), prefilled
            ),
            "rateLimited": lambda scenario: rate_limited(
                fake_model([scenario.reply]), RateLimiter(acquire=checked)
            ),
        }
        for combinator, make in ports.items():
            for case in model_port_contract(make):
                try:
                    await case.run()
                except Exception as error:
                    failures.append(f"{combinator}: {case.name}: {error}")
        self.assertEqual(failures, [])
