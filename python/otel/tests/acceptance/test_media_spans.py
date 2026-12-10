# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Media in traces (M21, ADR 0026 §5; ADR 0025 §7): OpenTelemetry never records media.

The oracle is `conformance/fixtures/media/spans.json`, the spans the reference records for a run
whose input holds an inline image, a signed image URL and a PDF, and whose tool returns tool
content, with `content` span and then none; and the reference's own test, ported.
"""

import json

from lugos.core import (
    ContentPart,
    FilePart,
    ImagePart,
    JsonValue,
    TextPart,
    ToolContext,
    tool_content,
)
from lugos.otel import Redact, RedactWhere, traced_agent
from lugos.testing import OfflineAsyncTestCase, canonical, fake_model, fixed_clock

from ..support.media import PDF_DATA, PNG_DATA, fixture, media_agent, run_input
from ..support.recording import Call, RecordingTracer, agent_over, collect, reply, span_json, tool
from ..support.runs import as_int, as_list, as_object, as_str

SIGNED = "https://images.example.test/cat.webp?sig=SIGNED-SECRET"
INPUT: tuple[ContentPart, ...] = (
    TextPart(text="Compare ana@example.org with these."),
    ImagePart(media_type="image/png", data=PNG_DATA),
    ImagePart(media_type="image/webp", url=SIGNED),
    FilePart(media_type="application/pdf", filename="report.pdf", data=PDF_DATA),
)
FORBIDDEN = (PNG_DATA, PDF_DATA, SIGNED, "images.example.test", "SIGNED-SECRET")


def recording(find: str, by: str) -> tuple[list[tuple[str, RedactWhere]], Redact]:
    """Return a redact that replaces `find` by `by`, and the list of what it is given."""
    seen: list[tuple[str, RedactWhere]] = []

    def redact(text: str, where: RedactWhere) -> str:
        seen.append((text, where))
        return text.replace(find, by)

    return seen, redact


def _snapshot(_input: object, _ctx: ToolContext) -> object:
    return tool_content([ImagePart(media_type="image/png", data=PNG_DATA)], {"page": 1})


class MediaSpansTest(OfflineAsyncTestCase):
    """Spans of a run with media."""

    async def test_media_spans(self) -> None:
        """FR-PMD9: given traced with content span capture and a redact, inputs with an inline
        image, a signed image URL and a PDF, tool content, and the spans of media/spans.json, when
        the runs are traced, then the span attributes equal the reference's, each media part a
        blob with its modality and mime_type and no content, no exported attribute or event holds
        a payload or the URL, redact receives text only, and with capture off nothing changes
        """
        media = fixture("spans.json")
        forbidden = [as_str(each) for each in as_list(media["forbidden"])]
        cases = [as_object(each) for each in as_list(media["cases"])]
        self.assertEqual([case["name"] for case in cases], ["content span", "content none"])
        for case in cases:
            with self.subTest(case=case["name"]):
                run, trace = as_object(case["run"]), as_object(case["trace"])
                clock, rule = as_object(trace["clock"]), as_object(trace["redact"])
                seen, redact = recording(as_str(rule["find"]), as_str(rule["replace"]))

                tracer = RecordingTracer()
                agent = traced_agent(
                    media_agent(run),
                    tracer=tracer,
                    clock=fixed_clock(as_int(clock["start"]), as_int(clock["step"])),
                    content="span" if trace["content"] == "span" else "none",
                    redact=redact,
                )
                result = await agent.run(run_input(run["input"])).result
                self.assertEqual(result.stop_reason, "end")

                spans = json.loads(canonical([span_json(span) for span in tracer.spans]))
                self.assertEqual(spans, case["spans"])
                self.assertEqual([[text, where] for text, where in seen], case["redacted"])
                text = json.dumps([spans, [[text, where] for text, where in seen]])
                for each in forbidden:
                    self.assertNotIn(each, text)

    async def test_media_in_traces(self) -> None:
        """FR-MED11: given tracedAgent with content 'span' and a redact, inputs with an inline
        image, a signed image URL and a PDF, and a tool returning tool content, when the run is
        traced, then gen_ai.input.messages holds each media part as { type: 'blob', modality,
        mime_type } without content, modality image or document, no exported attribute or event
        holds a payload or the URL, redact receives text only, and with content 'none' nothing
        changes
        """
        for content in ("span", "none"):
            seen, redact = recording("ana@example.org", "[email]")

            tracer = RecordingTracer()
            model = fake_model(
                [
                    reply([], [Call(call_id="c1", name="snapshot", input='{"page":1}')]),
                    reply(["Both match."]),
                ]
            )
            agent = traced_agent(
                agent_over(model, tools=[tool("snapshot", _snapshot)]),
                tracer=tracer,
                content="span" if content == "span" else "none",
                redact=redact,
            )
            await collect(agent.run(INPUT))
            run = tracer.one("invoke_agent reader").attributes
            called = tracer.one("execute_tool snapshot").attributes
            if content == "span":
                blob = {"type": "blob", "modality": "image"}
                parts: list[JsonValue] = [
                    {"type": "text", "content": "Compare [email] with these."},
                    {**blob, "mime_type": "image/png"},
                    {**blob, "mime_type": "image/webp"},
                    {"type": "blob", "modality": "document", "mime_type": "application/pdf"},
                ]
                self.assertEqual(run["gen_ai.input.messages"], [{"role": "user", "parts": parts}])
                # Tool content is recorded as its output only.
                self.assertEqual(called["gen_ai.tool.call.result"], {"page": 1})
                self.assertIn(("Compare ana@example.org with these.", "user"), seen)
                self.assertIn(("Both match.", "assistant"), seen)
            else:
                self.assertEqual(seen, [])
                self.assertNotIn("gen_ai.input.messages", run)
                self.assertNotIn("gen_ai.tool.call.result", called)
            text = json.dumps([span_json(span) for span in tracer.spans]) + json.dumps(seen)
            for each in FORBIDDEN:
                self.assertNotIn(each, text)
