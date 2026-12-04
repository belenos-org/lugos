# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/usage/forbid-network-access-in-tests.test.ts
"""Task: make a test suite fail when any test reaches the network, with deny_network.

A suite installs one denial in its `tests/__init__.py`, and `OfflineTestCase` checks after each
test that its attempts did not grow; these tests stack a scoped denial on top of that suite-wide
one and restore it. Where the reference's tests call `fetch`, `WebSocket` and `EventSource`, these
make the attempts Python code makes: connections, datagrams and name lookups through `socket`.
"""

from typing import ClassVar

from lugos.testing import (
    NetworkAttempt,
    NetworkDenial,
    OfflineAsyncTestCase,
    OfflineTestCase,
    deny_network,
)

from ..support import network
from ..support.network import TARGET


class ForbidNetworkAccessTest(OfflineAsyncTestCase):
    """Forbid network access in tests."""

    async def test_scoped_denial(self) -> None:
        """FR-K2: given a scoped denyNetwork, when fetch, WebSocket and EventSource are used, then
        each is refused and recorded, and restore puts the previous globals back
        """
        previous = network.socket_functions()
        denial = deny_network()
        try:
            # Code under test that catches the error still leaves its attempt in `attempts`.
            try:
                network.tcp_connect()
                refused = "reached"
            except OSError as error:
                refused = str(error)
            self.assertEqual(
                refused, f"denyNetwork: connect to {TARGET} refused (tests run offline)"
            )
            for attempt in (
                network.tcp_connect_ex,
                network.udp_sendto,
                network.udp_sendmsg,
                network.create_connection,
                network.resolve,
            ):
                with self.assertRaisesRegex(ConnectionRefusedError, "refused"):
                    attempt()
            with self.assertRaisesRegex(ConnectionRefusedError, "refused"):
                await network.open_connection()
            self.assertEqual(
                denial.attempts,
                (
                    NetworkAttempt(api="connect", target=TARGET),
                    NetworkAttempt(api="connect_ex", target=TARGET),
                    NetworkAttempt(api="sendto", target=TARGET),
                    NetworkAttempt(api="sendmsg", target=TARGET),
                    NetworkAttempt(api="create_connection", target=TARGET),
                    NetworkAttempt(api="getaddrinfo", target="example.invalid:443"),
                    NetworkAttempt(api="connect", target=TARGET),
                ),
            )
        finally:
            denial.restore()
        self.assertEqual(network.socket_functions(), previous)
        self.assertIsInstance(denial, NetworkDenial)

    async def test_target_as_text(self) -> None:
        """given a fetch of a Request or of a URL object, when it is refused, then the attempt
        records its URL as text
        """
        # Python's counterparts: an address given as a tuple, or as the bytes of a Unix path.
        denial = deny_network()
        try:
            with self.assertRaisesRegex(ConnectionRefusedError, "refused"):
                network.unix_connect(b"/run/lugos-test.sock")
            with self.assertRaisesRegex(ConnectionRefusedError, "refused"):
                network.tcp_connect()
        finally:
            denial.restore()
        self.assertEqual(
            [attempt.target for attempt in denial.attempts], ["/run/lugos-test.sock", TARGET]
        )

    async def test_stacked_denials(self) -> None:
        """given two stacked denials, when a fetch is refused and both are restored in reverse
        order, even twice, then only the innermost records it and the globals are those from
        before
        """
        before = network.socket_functions()
        outer = deny_network()
        inner = deny_network()
        with self.assertRaisesRegex(ConnectionRefusedError, "refused"):
            network.tcp_connect()
        inner.restore()
        self.assertEqual([len(inner.attempts), len(outer.attempts)], [1, 0])

        with self.assertRaisesRegex(ConnectionRefusedError, "refused"):
            network.tcp_connect()
        outer.restore()
        self.assertEqual(len(outer.attempts), 1)

        # restore() is idempotent: a second restore() does not reinstall the inner stand-ins.
        inner.restore()
        self.assertEqual(network.socket_functions(), before)

    def test_absent_again(self) -> None:
        """given a runtime without EventSource, when a denial is installed and restored, then
        EventSource is absent again
        """
        # socket.socket inherits `connect` from the C socket type; here the suite-wide denial
        # defined one, so remove it first: after the restore, it is inherited again.
        outer = deny_network()
        network.forget_connect()
        denial = deny_network()
        self.assertTrue(network.defines_connect())
        denial.restore()
        self.assertFalse(network.defines_connect())
        outer.restore()


class SuiteWideDenialTest(OfflineTestCase):
    """given one denial checked after each test, when a test swallows a refused fetch, then the
    test sees the attempt
    """

    # The suite-wide shape: one denial installed for the whole suite, and a check after each test
    # that no new attempt was refused. Here it wraps one test class, whose tests run in name order.
    denial: ClassVar[NetworkDenial]
    checked: ClassVar[int] = 0

    @classmethod
    def setUpClass(cls) -> None:
        """Install the denial for the class."""
        cls.denial = deny_network()

    @classmethod
    def tearDownClass(cls) -> None:
        """Restore it."""
        cls.denial.restore()

    def tearDown(self) -> None:
        """Fail if the test left a new refused attempt."""
        fresh = self.denial.attempts[SuiteWideDenialTest.checked :]
        SuiteWideDenialTest.checked = len(self.denial.attempts)
        self.assertEqual(fresh, (), "network attempts refused by deny_network")
        super().tearDown()

    def test_1_offline(self) -> None:
        """then the after-each check passes when the code under test stays offline"""
        self.assertEqual(self.denial.attempts, ())

    def test_2_caught(self) -> None:
        """then the attempt is recorded even though the code under test caught the error"""
        try:
            network.tcp_connect()
            fallback = "online"
        except OSError:
            fallback = "offline"
        self.assertEqual(fallback, "offline")
        self.assertEqual(self.denial.attempts, (NetworkAttempt(api="connect", target=TARGET),))
        # In a real suite the after-each check fails here; this page acknowledges the attempt.
        SuiteWideDenialTest.checked = len(self.denial.attempts)
