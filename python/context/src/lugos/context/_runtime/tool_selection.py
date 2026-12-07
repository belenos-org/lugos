# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Tool selection (ADR 0016, section 8).

The caller's `select` names the tools a step offers; the agent's order is kept, so that the tool
list changes as little as possible.
"""

from collections.abc import Awaitable, Callable, Sequence
from dataclasses import replace

from lugos.core import Middleware, PrepareContext, PreparedRequest, ToolSpec

from .compaction import settled


def tool_selection(
    *,
    select: Callable[
        [PrepareContext, tuple[ToolSpec, ...]], Sequence[str] | Awaitable[Sequence[str]]
    ],
    always: Sequence[str] = (),
    end_on: str | None = None,
) -> Middleware:
    """Return a middleware whose `prepare_model` hides the tools `select` does not name.

    `select` returns the names of the tools to offer at this step; names not in the request are
    ignored. `always` names tools offered at every step. `end_on` names the agent's end tool, which
    is always offered: give it the agent's own `end_on`, which the hook cannot see. A tool chosen
    by the agent's `tool_choice` goes in `always`.
    """

    async def prepare(ctx: PrepareContext, request: PreparedRequest) -> PreparedRequest:
        offered = {*(await settled(select(ctx, request.tools))), *always}
        if end_on is not None:
            offered.add(end_on)
        return replace(request, tools=tuple(spec for spec in request.tools if spec.name in offered))

    return Middleware(prepare_model=prepare)
