# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/acceptance/disabled.test.ts
"""FR-OT3 (ADR 0010, section 5): without traced_agent nothing is traced.

Importing the package and building a traced agent has no side effect. Python has no global
tracer provider to register (lugos.otel never reads one): the counting tracer below stands for
the application's, and the import runs in a fresh module scope by removing the package's modules
from `sys.modules` first.
"""

import importlib
import sys
import threading

from lugos.core import ReportedUsage
from lugos.testing import OfflineAsyncTestCase, fake_model

from .. import SUITE_DENIAL
from ..support.recording import Call, RecordingTracer, agent_over, collect, reply, tool


class DisabledTest(OfflineAsyncTestCase):
    """FR-OT3 nothing is traced without traced_agent."""

    async def test_disabled(self) -> None:
        """FR-OT3: given a provider registered globally with a span processor counting onStart
        and an exporter counting exports, unregistered in a finally, and a fresh module scope,
        when an agent runs without tracedAgent and @lugos/otel is imported and tracedAgent built
        but not run, then the processor counts 0 started spans and the exporter 0 exports, and
        the import and the call add no globalThis key, start no timer and call no fetch
        """
        tracer = RecordingTracer()
        agent = agent_over(
            fake_model(
                [
                    reply([], [Call(call_id="call-1", name="lookup")], ReportedUsage()),
                    reply(["Done."]),
                ]
            ),
            tools=[tool("lookup")],
        )
        events = await collect(agent.run("Go"))
        self.assertEqual(type(events[-1]).__name__, "RunFinished")

        saved = {
            name: module for name, module in sys.modules.items() if name.startswith("lugos.otel")
        }
        for name in saved:
            del sys.modules[name]
        try:
            modules = set(sys.modules) - {
                name for name in sys.modules if name.startswith("lugos.otel")
            }
            threads = threading.enumerate()
            attempts = len(SUITE_DENIAL.attempts)
            otel = importlib.import_module("lugos.otel")
            traced = otel.traced_agent(agent, tracer=tracer)
            self.assertEqual(traced.name, "reader")
            loaded = {
                name for name in set(sys.modules) - modules if not name.startswith("lugos.otel")
            }
            self.assertEqual(loaded, set())  # no module of its own beyond lugos.core's
            self.assertEqual(threading.enumerate(), threads)  # no timer, no thread
            self.assertEqual(len(SUITE_DENIAL.attempts), attempts)  # no network attempt
        finally:
            sys.modules.update(saved)

        self.assertEqual(tracer.spans, [])
