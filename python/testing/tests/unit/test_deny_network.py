# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The suite-wide network denial of the offline test cases (FR-LANG15, ADR 0018, section 6)."""

import unittest
from collections.abc import Callable

from lugos.testing import OfflineAsyncTestCase, OfflineTestCase

from ..support import network
from ..support.network import TARGET


def _run(*cases: unittest.TestCase) -> unittest.TestResult:
    result = unittest.TestResult()
    unittest.TestSuite(cases).run(result)
    return result


def _messages(failures: list[tuple[unittest.TestCase, str]]) -> list[str]:
    return [trace.strip().splitlines()[-1] for _, trace in failures]


class OfflineTestCasesTest(OfflineTestCase):
    """Planted tests that reach the network fail, even when they catch their refusal."""

    def test_planted_attempts_fail(self) -> None:
        """FR-LANG15: given planted tests that open a TCP connection, send a UDP datagram with
        sendto and with sendmsg, and call asyncio.open_connection, when they run, then each
        fails with deny_network's refusal naming the target
        """
        attempts: dict[str, Callable[[], object]] = {
            "connect": network.tcp_connect,
            "sendto": network.udp_sendto,
            "sendmsg": network.udp_sendmsg,
        }

        class Planted(OfflineTestCase):
            def runTest(self) -> None:  # noqa: N802 - unittest's name
                attempts[self.api]()

            def __init__(self, api: str) -> None:
                super().__init__()
                self.api = api

        class PlantedAsync(OfflineAsyncTestCase):
            async def asyncTearDown(self) -> None:
                pass

            async def runTest(self) -> None:  # noqa: N802 - unittest's name
                await network.open_connection()

        result = _run(*(Planted(api) for api in attempts), PlantedAsync())
        self.assertEqual(result.testsRun, 4)
        refusal = (
            "ConnectionRefusedError: denyNetwork: {} to " + TARGET + " refused (tests run offline)"
        )
        self.assertEqual(
            _messages(result.errors),
            [refusal.format(api) for api in ("connect", "sendto", "sendmsg", "connect")],
        )

    def test_swallowed_attempt_fails(self) -> None:
        """FR-LANG15: given planted tests that catch their refused attempt so that they would
        pass, when they run, then each fails in the tearDown of OfflineTestCase or
        OfflineAsyncTestCase, naming the target
        """

        class Swallowing(OfflineTestCase):
            def runTest(self) -> None:  # noqa: N802 - unittest's name
                try:
                    network.tcp_connect()
                except OSError:
                    pass

        class SwallowingAsync(OfflineAsyncTestCase):
            async def runTest(self) -> None:  # noqa: N802 - unittest's name
                try:
                    await network.open_connection()
                except OSError:
                    pass

        result = _run(Swallowing(), SwallowingAsync())
        self.assertEqual((result.testsRun, result.errors), (2, []))
        message = (
            "AssertionError: network attempts refused by the suite-wide deny_network: "
            f"connect to {TARGET}"
        )
        self.assertEqual(_messages(result.failures), [message, message])
