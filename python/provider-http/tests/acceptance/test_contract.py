# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/acceptance/contract.test.ts
"""FR-A4: the ModelPort contract, run against chat over cassettes written for its scenarios."""

from lugos.core import ModelPort
from lugos.provider_http import http_provider
from lugos.testing import (
    ModelPortScenario,
    OfflineAsyncTestCase,
    model_port_contract,
    record_replay,
)

from ..support.cassettes import BASE_URL, CASSETTES


def make_port(scenario: ModelPortScenario) -> ModelPort:
    """Return the chat model over the contract cassettes of `scenario`."""
    return http_provider(
        name="scaleway",
        base_url=BASE_URL,
        api_key=lambda _signal: "test-key",
        transport=record_replay(CASSETTES / "contract" / scenario.name.replace(" ", "-"), "replay"),
    ).chat("mistral-small-3.2-24b-instruct-2506")


class ContractTest(OfflineAsyncTestCase):
    """httpProvider chat contract."""

    async def test_contract(self) -> None:
        """FR-A4: given the provider over contract cassettes, when the contract case "${name}"
        runs, then it passes
        """
        cases = model_port_contract(make_port)
        self.assertTrue(cases)
        for case in cases:
            with self.subTest(case.name):
                await case.run()
