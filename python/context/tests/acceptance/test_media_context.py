# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Redaction and compaction of media messages (M21, ADR 0026 §5; ADR 0025 §7 and §9).

The oracle is `conformance/fixtures/media/context.json`: what the reference's `redactMessages`
gives and is given, and, for a compaction whose head holds an image and a PDF by URL, what its
trigger, its summarizer and the model see, with the default `mediaTokens` and with 500.
"""

import json
from collections.abc import Awaitable, Callable, Sequence
from pathlib import Path

from lugos.context import CompactionView, RedactWhere, Summary, compaction, redact_messages
from lugos.core import (
    MEDIA_TOKENS,
    JsonValue,
    Message,
    Middleware,
    PrepareContext,
    json_text,
    message_from_json,
    message_to_json,
    stream_part_from_json,
)
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.runs import agent_of, as_int, as_list, as_object, as_str, run_input

MEDIA = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "media"


def _fixture() -> dict[str, JsonValue]:
    value: JsonValue = json.loads((MEDIA / "context.json").read_text("utf-8"))
    assert isinstance(value, dict)
    return value


def _json(messages: Sequence[Message]) -> list[JsonValue]:
    return [message_to_json(message) for message in messages]


def bound(messages: Sequence[JsonValue], tools: JsonValue, media_tokens: int) -> int:
    """Return the bound of ADR 0025 §9 for messages and tools: bytes without `data`, plus media."""
    media = 0

    def bare(value: JsonValue) -> JsonValue:
        nonlocal media
        if isinstance(value, list):
            return [bare(each) for each in value]
        if not isinstance(value, dict):
            return value
        media += ("data" in value) + ("url" in value)
        return {key: bare(each) for key, each in value.items() if key != "data"}

    text = json_text(bare({"messages": list(messages), "tools": tools}))
    return len(text.encode("utf-8")) + media * media_tokens


def recorders() -> tuple[
    list[JsonValue],
    list[JsonValue],
    Callable[[CompactionView], bool],
    Callable[[tuple[Message, ...], PrepareContext], Awaitable[Summary]],
]:
    """Return a trigger that always holds and a summarizer, and the lists of what they see."""
    triggers: list[JsonValue] = []
    heads: list[JsonValue] = []

    def trigger(view: CompactionView) -> bool:
        triggers.append({"messages": _json(view.messages), "requestBytes": view.request_bytes})
        return True

    async def summarize(head: tuple[Message, ...], _ctx: PrepareContext) -> Summary:
        heads.append(_json(head))
        return Summary(text=f"summary {len(heads)}")

    return triggers, heads, trigger, summarize


def compacting(
    trigger: Callable[[CompactionView], bool],
    summarize: Callable[[tuple[Message, ...], PrepareContext], Awaitable[Summary]],
    media_tokens: int | None,
    keep_steps: int = 1,
    chunk_steps: int = 1,
) -> Middleware:
    """Return a compaction with a fresh memo, given `media_tokens` only when it is not None."""
    if media_tokens is None:
        return compaction(
            trigger=trigger,
            summarize=summarize,
            keep_steps=keep_steps,
            chunk_steps=chunk_steps,
            memo={},
        )
    return compaction(
        trigger=trigger,
        summarize=summarize,
        keep_steps=keep_steps,
        chunk_steps=chunk_steps,
        memo={},
        media_tokens=media_tokens,
    )


class MediaContextTest(OfflineAsyncTestCase):
    """Redaction keeps media; compaction counts it as the core's input bound does."""

    async def test_media_context(self) -> None:
        """FR-PMD10: given media/context.json, messages with text and media parts and a
        compaction whose head holds an image, when redact_messages and compaction run, then each
        text is redacted and each media part equals the input, summarize receives the head with
        its image, and the trigger's request bytes equal request_byte_length with the option's
        media_tokens, default MEDIA_TOKENS, a URL part's own bytes counted
        """
        given = _fixture()
        redaction = as_object(given["redaction"])
        find, by = as_str(redaction["find"]), as_str(redaction["replace"])
        seen: list[JsonValue] = []

        def redact(text: str, where: RedactWhere) -> str:
            seen.append([text, where])
            return text.replace(find, by)

        messages = [message_from_json(each) for each in as_list(redaction["messages"])]
        self.assertEqual(_json(redact_messages(messages, redact)), redaction["redacted"])
        self.assertEqual(seen, redaction["seen"])

        cases = [as_object(each) for each in as_list(as_object(given["compaction"])["cases"])]
        self.assertEqual(len(cases), 2)
        for case in cases:
            with self.subTest(case=case["name"]):
                run = as_object(case["run"])
                triggers, heads, trigger, summarize = recorders()
                tokens = case["mediaTokens"]
                middleware = compacting(
                    trigger,
                    summarize,
                    None if tokens is None else as_int(tokens),
                    as_int(case["keepSteps"]),
                    as_int(case["chunkSteps"]),
                )
                scripted = as_object(run["model"])
                turns = [
                    [stream_part_from_json(part) for part in as_list(turn)]
                    for turn in as_list(scripted["turns"])
                ]
                model = fake_model(turns, id=as_str(scripted["id"]))
                result = await agent_of(run, middleware, model).run(run_input(run["input"])).result
                self.assertEqual(result.stop_reason, "end")
                self.assertEqual(triggers, case["triggers"])
                self.assertEqual(heads, case["heads"])
                self.assertEqual([_json(r.messages) for r in model.requests], case["requests"])
                count = MEDIA_TOKENS if tokens is None else as_int(tokens)
                for each in triggers:
                    view = as_object(each)
                    planned = as_list(view["messages"])
                    self.assertEqual(view["requestBytes"], bound(planned, case["tools"], count))
