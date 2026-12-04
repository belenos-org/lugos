# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The suite-wide network denial of the offline test cases (FR-LANG15, ADR 0018, section 6)."""

import unittest
from collections.abc import Callable

from lugos.testing import NetworkAttempt, OfflineAsyncTestCase, OfflineTestCase, deny_network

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


class AllowanceTest(OfflineTestCase):
    """A nested denial that lets one loopback target through, as the transport's tests need."""

    def test_nested_allowance(self) -> None:
        """FR-LANG43: given a nested deny_network instance stacked on the suite's that allows
        127.0.0.1 and one port, when a connection to that port, a lookup of it and a connection to
        another port are made, then the first two reach the socket functions, the third is
        refused and recorded in the nested instance's attempts only, and restore puts back the
        suite's functions
        """
        before = network.socket_functions()
        with network.listener() as server:
            port = server.getsockname()[1]
            other = f"127.0.0.1:{port + 1 if port < 65535 else port - 1}"
            nested = deny_network(allow=[f"127.0.0.1:{port}"])
            try:
                network.loopback_connect(port)
                network.resolve("127.0.0.1", port)
                with self.assertRaisesRegex(
                    ConnectionRefusedError, f"denyNetwork: connect to {other} refused"
                ):
                    network.loopback_connect(int(other.split(":")[1]))
            finally:
                nested.restore()
        self.assertEqual(nested.attempts, (NetworkAttempt(api="connect", target=other),))
        self.assertEqual(network.socket_functions(), before)
