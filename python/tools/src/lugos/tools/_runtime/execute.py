# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Running a tool's `execute`, which returns a value or an awaitable of one."""

import inspect
from collections.abc import Callable
from typing import TypeVar

from lugos.core import ToolContext

_Input = TypeVar("_Input")


async def execute(
    run: Callable[[_Input, ToolContext], object], input: _Input, ctx: ToolContext
) -> object:
    """Return what `run` returns, awaited when it is an awaitable."""
    value = run(input, ctx)
    return await value if inspect.isawaitable(value) else value
