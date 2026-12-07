# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""A limiter that settles `acquire` after the signal aborted.

The reference checks the signal inside the `try` whose `finally` releases, so the slot such a
limiter hands out is released; the port is never called.
"""

from collections.abc import AsyncIterator, Callable

from lugos.core import AbortController, AbortSignal, ModelRequest, ModelStreamPart
from lugos.models import RateLimiter, rate_limited
from lugos.testing import OfflineAsyncTestCase

from ..support.ports import Counting, collect, parts, request


class LateAcquireTest(OfflineAsyncTestCase):
    """rate_limited with an acquire that ignores the abort."""

    async def test_releases_once(self) -> None:
        """FR-PRT6: given a limiter whose acquire settles with a release after the signal aborted,
        when the model call streams, then the abort reason is raised, the port is never called and
        the release is called exactly once
        """
        controller = AbortController()
        releases: list[str] = []

        async def acquire(_req: ModelRequest, _signal: AbortSignal) -> Callable[[], None]:
            controller.abort(RuntimeError("user left"))
            return lambda: releases.append("release")

        def behaviour(req: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
            return parts()(req, signal)

        port = Counting("host:model", behaviour)
        model = rate_limited(port, RateLimiter(acquire=acquire))
        out, error = await collect(model, request(), controller.signal)
        self.assertEqual((out, str(error)), ([], "user left"))
        self.assertEqual(port.calls, 0)
        self.assertEqual(releases, ["release"])
