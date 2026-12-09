# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/models/test/acceptance/cached-model-keys.test.ts
"""FR-RES17 (plan.md, M12; ADR 0015, section 7): the keys cached_model reads.

The default key changes with each field of a model request, and stays the same for the same
request; a caller key is called for each model call, so one request read for two tenants reads two
keys.
"""

from collections.abc import AsyncIterator
from dataclasses import replace

from lugos.core import (
    AbortSignal,
    FinishPart,
    FinishReason,
    JsonFormat,
    ModelRequest,
    ModelStreamPart,
    NamedTool,
    TextDeltaPart,
    TextPart,
    ToolSpec,
    UserMessage,
)
from lugos.models import cached_model
from lugos.testing import OfflineAsyncTestCase

from ..support.ports import Counting, MemoryCache, collect, parts, request, settle

STOP = FinishPart(finish_reason=FinishReason(unified="stop"))


class CachedModelKeysTest(OfflineAsyncTestCase):
    """the keys cachedModel reads."""

    async def test_each_field(self) -> None:
        """given a full request and variants that each change exactly one of its fields, when each
        streams through cachedModel with the default key, then each variant reads its own key,
        distinct from the base’s, and the base repeated reads the same key
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        cache = MemoryCache()
        model = cached_model(Counting("host:model", parts(STOP)), cache)
        tool = ToolSpec(name="lookup", description="Look up an order.", input_schema={})
        base: ModelRequest = replace(
            request(tools=(tool,), temperature=0.5, max_output_tokens=64), seed=7
        )
        variants: dict[str, ModelRequest] = {
            "messages": replace(base, messages=(UserMessage(content=(TextPart(text="Hey"),)),)),
            "tools": replace(base, tools=(replace(tool, description="Look up a parcel."),)),
            "a named toolChoice": replace(base, tool_choice=NamedTool(name="lookup")),
            "toolChoice required": replace(base, tool_choice="required"),
            "a json responseFormat": replace(
                base, response_format=JsonFormat(schema={"type": "object"})
            ),
            "maxOutputTokens 0": replace(base, max_output_tokens=0),
            "no maxOutputTokens": replace(base, max_output_tokens=None),
            "temperature 0": replace(base, temperature=0.0),
            "no temperature": replace(base, temperature=None),
            "seed 8": replace(base, seed=8),
            "no seed": replace(base, seed=None),
        }

        await collect(model, base)
        await settle()
        await collect(model, replace(base))
        first, again = cache.reads
        self.assertEqual(again, first)
        keys: dict[str, str] = {}
        for name, variant in variants.items():
            await collect(model, variant)
            keys[name] = cache.reads[-1]
            self.assertNotEqual(keys[name], first, name)
        self.assertEqual(len(set(keys.values())), len(variants))

    async def test_tenant_key(self) -> None:
        """given a caller key that names the current tenant, when the same request streams for
        acme, globex, acme, then globex, then the port is called after each 1, 2, 2 and 2 times,
        and acme and globex each replay their own reply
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
            streamed, _ = await collect(model, request())
            await settle()
            calls.append(port.calls)
            replies.append("".join(p.delta for p in streamed if isinstance(p, TextDeltaPart)))

        self.assertEqual(calls, [1, 2, 2, 2])
        self.assertEqual(replies, ["Reply 1", "Reply 2", "Reply 1", "Reply 2"])
        self.assertEqual(cache.reads, ["acme/hello", "globex/hello", "acme/hello", "globex/hello"])
