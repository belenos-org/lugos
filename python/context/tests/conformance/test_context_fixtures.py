# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""`conformance/fixtures/context/{compaction,redaction}.json`, replayed (ADR 0021, section 3).

Each case's `setup` is a scripted run that this port's core replays, with the middleware under
test as its only `prepare_model` hook. Each model call's request, before and after the hook, is
compared with the fixture's text byte for byte; for compaction also the request bytes the
trigger saw, the memo key asked for, the head it hashes and whether the summarizer ran. Python
replays every case exactly, the D-9 ones included.
"""

import hashlib
import json
from pathlib import Path

from lugos.context import CompactionView, RedactWhere, Summary, compaction, redaction
from lugos.core import JsonValue, Message, PrepareContext, json_text, message_to_json
from lugos.testing import OfflineAsyncTestCase

from ..support.runs import agent_of, as_int, as_list, as_object, as_str, recorded

FIXTURES = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "context"


def cases(name: str) -> list[dict[str, JsonValue]]:
    """Return the cases of one fixture file."""
    fixture = as_object(json.loads((FIXTURES / name).read_text("utf-8")))
    return [dict(as_object(case)) for case in as_list(fixture["cases"])]


class Asked:
    """What the trigger, the memo and the summarizer saw during one model call."""

    def __init__(self, request_bytes: int) -> None:
        """Start with the request bytes the trigger saw, and nothing asked of the memo."""
        self.request_bytes = request_bytes
        self.key: str | None = None
        self.head: str | None = None
        self.summarized = False


class ContextFixturesTest(OfflineAsyncTestCase):
    """The context fixtures replay exactly."""

    async def test_compaction(self) -> None:
        """FR-PRT5: given each compaction case of conformance/fixtures/context/compaction.json,
        when its run is replayed with compaction as the prepare_model hook, then each model call's
        request before and after, the request bytes, the memo key, the head and whether the
        summarizer ran equal the fixture's, the D-9 case included
        """
        for case in cases("compaction.json"):
            with self.subTest(case=case["name"]):
                await self.replay_compaction(case)

    async def replay_compaction(self, case: dict[str, JsonValue]) -> None:
        """Replay one compaction case."""
        options = as_object(case["options"])
        namespace = options["namespace"]
        at_least = as_int(options["requestBytesAtLeast"])
        memo: dict[str, str] = {}
        heads: dict[str, str] = {}
        asked: list[Asked] = []

        class Memo:
            def get(self, key: str) -> str | None:
                asked[-1].key, asked[-1].head = key, heads.get(key)
                return memo.get(key)

            def set(self, key: str, text: str) -> None:
                memo[key] = text

        def trigger(view: CompactionView) -> bool:
            asked.append(Asked(view.request_bytes))
            return view.request_bytes >= at_least

        async def summarize(head: tuple[Message, ...], _ctx: PrepareContext) -> Summary:
            text = json_text([namespace, [message_to_json(m) for m in head]])
            key = hashlib.sha256(text.encode()).hexdigest()
            self.assertEqual(key, asked[-1].key)
            heads[key] = asked[-1].head = text
            asked[-1].summarized = True
            summary = as_str(options["summary"])
            return Summary(text=f"{summary} ({len(head)} messages)")

        calls: list[tuple[str, str]] = []
        middleware = compaction(
            trigger=trigger,
            summarize=summarize,
            keep_steps=as_int(options["keepSteps"]),
            chunk_steps=as_int(options["chunkSteps"]),
            memo=Memo(),
            namespace=None if namespace is None else as_str(namespace),
        )
        agent = agent_of(as_object(case["setup"]), recorded(middleware, calls))
        result = await agent.run(as_str(as_object(case["setup"])["input"])).result
        self.assertEqual(result.stop_reason, "end")

        expected = [as_object(call) for call in as_list(case["calls"])]
        self.assertEqual(len(calls), len(expected))
        self.assertEqual(len(asked), len(expected))
        for (before, after), seen, call in zip(calls, asked, expected, strict=True):
            self.assertEqual(before, call["before"])
            self.assertEqual(seen.request_bytes, call["requestBytes"])
            self.assertEqual(seen.key, call["memoKey"])
            self.assertEqual(seen.head, call["head"])
            self.assertEqual(seen.summarized, call["summarized"])
            self.assertEqual(after, call["after"])

    async def test_redaction(self) -> None:
        """FR-PRT5: given each redaction case of conformance/fixtures/context/redaction.json,
        when its run is replayed with redaction as the prepare_model hook, then each model call's
        request before and after equals the fixture's, the D-9 case included
        """
        for case in cases("redaction.json"):
            with self.subTest(case=case["name"]):
                markers = [as_str(marker) for marker in as_list(case["markers"])]

                def redact(text: str, where: RedactWhere, markers: list[str] = markers) -> str:
                    for marker in markers:
                        text = text.replace(marker, f"[{where}]")
                    return text

                calls: list[tuple[str, str]] = []
                agent = agent_of(as_object(case["setup"]), recorded(redaction(redact), calls))
                result = await agent.run(as_str(as_object(case["setup"])["input"])).result
                self.assertEqual(result.stop_reason, "end")
                expected = [as_object(call) for call in as_list(case["calls"])]
                self.assertEqual(
                    calls, [(as_str(c["before"]), as_str(c["after"])) for c in expected]
                )
