# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/configuration.test.ts
"""Agent configuration."""

import asyncio
import builtins
import importlib
import sys
import threading
from collections.abc import AsyncIterator
from dataclasses import replace
from unittest import mock

import lugos.core
from lugos.core import (
    AbortSignal,
    Budget,
    LugosConfigError,
    ModelRequest,
    ModelStreamPart,
    Tool,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase


class Model:
    """A model that streams nothing."""

    id = "test:model"

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield nothing."""
        for part in ():
            yield part


class ConfigurationTest(OfflineAsyncTestCase):
    """Agent configuration."""

    async def test_limits(self) -> None:
        """FR-C4: given limits that are not a positive integer number of steps or non-negative
        integer token counts, when defineAgent is called, then it throws LugosConfigError, and
        importing the package and defining an agent add no globalThis key, start no timer and
        call no fetch
        """
        names = set(vars(builtins))
        modules = set(sys.modules)
        threads = threading.active_count()
        tasks = asyncio.all_tasks()
        loop = asyncio.get_running_loop()
        with (
            mock.patch.object(loop, "call_later", wraps=loop.call_later) as later,
            mock.patch.object(loop, "call_at", wraps=loop.call_at) as at,
        ):
            core = importlib.reload(lugos.core)
            for budget in (
                Budget(max_steps=0),
                Budget(max_steps=1, max_input_tokens=-1),
                replace(Budget(max_steps=1), **{"max_output_tokens": 1.5}),
            ):
                with self.assertRaises(LugosConfigError):
                    core.define_agent(name="a", model=Model(), budget=budget)
            agent = core.define_agent(
                name="a", model=Model(), budget=Budget(max_steps=1, max_output_tokens=100)
            )

            self.assertEqual(agent.name, "a")
            self.assertEqual(set(vars(builtins)), names)
            # Python's counterpart of a fetch: no network module is loaded.
            self.assertEqual(
                {name for name in set(sys.modules) - modules if name.split(".")[0] in NETWORK},
                set(),
            )
            self.assertEqual(threading.active_count(), threads)
            self.assertEqual(asyncio.all_tasks(), tasks)
            later.assert_not_called()
            at.assert_not_called()

    async def test_duplicate_tool_names(self) -> None:
        """FR-MD2: given defineAgent with two tools named publish, and with distinct names, when
        the agents are defined, then the first throws LugosConfigError naming publish and the
        second is defined
        """

        def tool(name: str) -> Tool[object]:
            return Tool(
                name=name,
                description=f"The {name} tool.",
                input_schema={"type": "object"},
                effect="external",
                execute=lambda _input, _ctx: name,
            )

        budget = Budget(max_steps=1)
        with self.assertRaisesRegex(LugosConfigError, "publish"):
            define_agent(
                name="a",
                model=Model(),
                budget=budget,
                tools=[tool("publish"), tool("look"), tool("publish")],
            )
        distinct = define_agent(
            name="a", model=Model(), budget=budget, tools=[tool("publish"), tool("look")]
        )
        self.assertEqual(distinct.name, "a")


NETWORK = {"socket", "ssl", "http", "urllib"}
