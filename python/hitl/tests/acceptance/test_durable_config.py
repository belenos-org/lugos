# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/hitl/test/acceptance/durable-config.test.ts
"""A desk's `runs` configuration (ADR 0008, section 3): FR-LS5, with lugos.hitl imported again.

Python's counterparts of the reference's globals, timers and fetch are the builtins, threads,
tasks, the event loop's timers and the network modules.
"""

import asyncio
import builtins
import importlib
import math
import sys
import threading
from unittest import mock

import lugos.hitl
from lugos.core import LugosConfigError
from lugos.testing import OfflineAsyncTestCase, fixed_clock, sequential_ids

NETWORK = {"socket", "ssl", "http", "urllib", "asyncio.streams"}
"""The modules a network call would load."""


class RunsConfigurationTest(OfflineAsyncTestCase):
    """the runs configuration."""

    async def test_runs(self) -> None:
        """FR-LS5: given createApprovals with runs whose leaseMs is 0, −1, 1.5 or NaN, or without
        ids; a fresh module scope, when the desks are created; @lugos/hitl is imported and
        memoryRunStore(), createApprovals({ store, clock, runs }) and durableRun() are called, then
        each invalid desk throws LugosConfigError. The import and calls add no globalThis key,
        start no timer and call no fetch
        """  # noqa: RUF002 (the reference title's minus sign, verbatim)
        names = set(vars(builtins))
        modules = set(sys.modules)
        threads = threading.active_count()
        tasks = asyncio.all_tasks()
        loop = asyncio.get_running_loop()
        with (
            mock.patch.object(loop, "call_later", wraps=loop.call_later) as later,
            mock.patch.object(loop, "call_at", wraps=loop.call_at) as at,
        ):
            hitl = importlib.reload(lugos.hitl)
            store = hitl.memory_approval_store()
            clock = fixed_clock(0)
            run_store = hitl.memory_run_store()
            ids = sequential_ids("lease-")
            for lease_ms in (0, -1, 1.5, math.nan):
                with self.subTest(lease_ms), self.assertRaises(LugosConfigError):
                    runs = hitl.DurableRuns(store=run_store, ids=ids, lease_ms=lease_ms)
                    hitl.create_approvals(store=store, clock=clock, runs=runs)
            without_ids = hitl.DurableRuns(store=run_store, ids=None, lease_ms=1_000)
            with self.assertRaises(LugosConfigError):
                hitl.create_approvals(store=store, clock=clock, runs=without_ids)
            runs = hitl.DurableRuns(store=run_store, ids=ids, lease_ms=1_000)
            desk = hitl.create_approvals(store=store, clock=clock, runs=runs)
            self.assertEqual(list(desk.durable_run().journal), [])

            self.assertEqual(set(vars(builtins)), names)
            self.assertEqual(
                {name for name in set(sys.modules) - modules if name.split(".")[0] in NETWORK},
                set(),
            )
            self.assertEqual(threading.active_count(), threads)
            self.assertEqual(asyncio.all_tasks(), tasks)
            later.assert_not_called()
            at.assert_not_called()
