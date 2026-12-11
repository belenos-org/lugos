# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Media in traces (M21, ADR 0026 §5; ADR 0025 §7): OpenTelemetry never records media.

The oracle is `conformance/fixtures/media/spans.json`, the spans the reference records for a run
whose input holds an inline image, a signed image URL and a PDF, and whose tool returns tool
content, with `content` span and then none.
"""

import json

from lugos.otel import Redact, RedactWhere, traced_agent
from lugos.testing import OfflineAsyncTestCase, canonical, fixed_clock

from ..support.media import fixture, media_agent, run_input
from ..support.recording import RecordingTracer, span_json
from ..support.runs import as_int, as_list, as_object, as_str


def recording(find: str, by: str) -> tuple[list[tuple[str, RedactWhere]], Redact]:
    """Return a redact that replaces `find` by `by`, and the list of what it is given."""
    seen: list[tuple[str, RedactWhere]] = []

    def redact(text: str, where: RedactWhere) -> str:
        seen.append((text, where))
        return text.replace(find, by)

    return seen, redact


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
