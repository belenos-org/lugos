# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The bases of every lugos test case (ADR 0018, section 6).

Every test class derives from one of them, never from unittest's directly (`check-deps`). Each test
runs under the suite-wide `deny_network()`, installed by the package's `tests/__init__.py` (or by
the first test, if it is not), and its `tearDown` fails when the test left a new refused attempt in
that denial, even one the code under test caught, as the reference's `test-setup.ts` does.
"""

import unittest

from ._deny_network import suite_denial


class _Checked:
    count = 0


def _check(case: unittest.TestCase) -> None:
    attempts = suite_denial().attempts
    fresh = attempts[_Checked.count :]
    _Checked.count = len(attempts)
    if fresh:
        targets = ", ".join(f"{attempt.api} to {attempt.target}" for attempt in fresh)
        case.fail(f"network attempts refused by the suite-wide deny_network: {targets}")


class OfflineTestCase(unittest.TestCase):
    """The base of a synchronous lugos test case."""

    def setUp(self) -> None:
        """Install the suite-wide denial if no denial is installed yet."""
        suite_denial()

    def tearDown(self) -> None:
        """Fail if the test left a refused network attempt in the suite-wide denial."""
        _check(self)


class OfflineAsyncTestCase(unittest.IsolatedAsyncioTestCase):
    """The base of an asynchronous lugos test case, over `IsolatedAsyncioTestCase`."""

    def setUp(self) -> None:
        """Install the suite-wide denial if no denial is installed yet."""
        suite_denial()

    def tearDown(self) -> None:
        """Fail if the test left a refused network attempt in the suite-wide denial."""
        _check(self)
