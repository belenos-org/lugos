# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The default key of cached_model and each field of a model request.

From a full request, each variant changes exactly one field: the messages, the tools, the tool
choice (a named tool, required), the response format (JSON), the output limit (0, absent), the
temperature (0, absent) or the seed (another, absent). Each must read its own key.
"""

from dataclasses import replace

from lugos.core import (
    FinishPart,
    FinishReason,
    JsonFormat,
    ModelRequest,
    NamedTool,
    TextPart,
    ToolSpec,
    UserMessage,
)
from lugos.models import cached_model
from lugos.testing import OfflineAsyncTestCase

from ..support.ports import Counting, MemoryCache, collect, parts, settle
from ..support.ports import request as hi

STOP = FinishPart(finish_reason=FinishReason(unified="stop"))


class FieldKeysTest(OfflineAsyncTestCase):
    """One key per field of a model request."""

    async def test_each_field(self) -> None:
        """FR-RES17: given a full request and variants that each change exactly one of its fields,
        when each streams through cachedModel with the default key, then each variant reads its
        own key, distinct from the base's, and the base repeated reads the same key
        """
        cache = MemoryCache()
        model = cached_model(Counting("host:model", parts(STOP)), cache)
        tool = ToolSpec(name="lookup", description="Look up an order.", input_schema={})
        base: ModelRequest = replace(
            hi(tools=(tool,), temperature=0.5, max_output_tokens=64), seed=7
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
