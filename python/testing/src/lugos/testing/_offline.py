# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The bases of every lugos test case (ADR 0018, section 6).

Every test class derives from one of them, never from unittest's directly (`check-deps`). They
gain the check of the suite-wide network denial with `deny_network` (M15 T7); until then the
suites rely on the `--network=none` containers alone.
"""

import unittest


class OfflineTestCase(unittest.TestCase):
    """The base of a synchronous lugos test case."""


class OfflineAsyncTestCase(unittest.IsolatedAsyncioTestCase):
    """The base of an asynchronous lugos test case, over `IsolatedAsyncioTestCase`."""
