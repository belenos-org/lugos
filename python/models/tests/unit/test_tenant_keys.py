# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""A caller key that varies by tenant for the same request (ADR 0015, section 7).

The policy is the caller's: cached_model calls the key function for each model call, so one
request read for two tenants reads two keys and stores two replies.
"""

from collections.abc import AsyncIterator

from lugos.core import (
    AbortSignal,
    FinishPart,
    FinishReason,
    ModelRequest,
    ModelStreamPart,
    TextDeltaPart,
)
from lugos.models import cached_model
from lugos.testing import OfflineAsyncTestCase

from ..support.ports import Counting, MemoryCache, collect, request, settle


class TenantKeysTest(OfflineAsyncTestCase):
    """One request, two tenants."""

    async def test_tenant_key(self) -> None:
        """FR-RES17: given a caller key that names the current tenant, when the same request
        streams for acme, globex, acme, then globex, then the port is called after each 1, 2, 2
        and 2 times, and acme and globex each replay their own reply
        """

        async def numbered(
            _request: ModelRequest, _signal: AbortSignal
        ) -> AsyncIterator[ModelStreamPart]:
            yield TextDeltaPart(delta=f"Reply {port.calls}")
            yield FinishPart(finish_reason=FinishReason(unified="stop"))

        port = Counting("host:model", numbered)
        cache = MemoryCache()
        tenant = ["acme"]
        model = cached_model(port, cache, key=lambda _req: f"{tenant[0]}/hello")

        calls: list[int] = []
        replies: list[str] = []
        for name in ("acme", "globex", "acme", "globex"):
            tenant[0] = name
            parts, _ = await collect(model, request())
            await settle()
            calls.append(port.calls)
            replies.append("".join(p.delta for p in parts if isinstance(p, TextDeltaPart)))

        self.assertEqual(calls, [1, 2, 2, 2])
        self.assertEqual(replies, ["Reply 1", "Reply 2", "Reply 1", "Reply 2"])
        self.assertEqual(cache.reads, ["acme/hello", "globex/hello", "acme/hello", "globex/hello"])
