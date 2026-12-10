# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
# It ports packages/core/test/unit/media-input.test.ts once the pin moves (ADR 0026 §7).
"""The syntax rules of a run input's parts and the input-token bound with media (M20).

Each rule has an allowed and a refused example; a refused input raises before any event.
"""

from collections.abc import Sequence
from dataclasses import dataclass, replace

from lugos.core import (
    MEDIA_TOKENS,
    AgentEvent,
    Budget,
    ImagePart,
    JsonValue,
    LugosConfigError,
    RunFinished,
    TextPart,
    Tool,
    ToolContext,
    UserMessage,
    define_agent,
    request_byte_length,
    tool_content,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.media import loose_part
from ..support.scripted_model import (
    FixedClock,
    ScriptedModel,
    SequentialIds,
    text_turn,
    tool_turn,
)

PNG_DATA = "iVBORw0KGgo="
LOOK = TextPart(text="Look:")


@dataclass
class Attempt:
    """What a run of parts did: its model calls, and its events or the error it raised."""

    calls: int
    events: list[AgentEvent] | None = None
    error: Exception | None = None


async def attempt(part: JsonValue | None) -> Attempt:
    """Run `part` after a text part (or an empty list); return the model calls and events."""
    model = ScriptedModel([text_turn(["ok"])])
    agent = define_agent(
        name="a", model=model, budget=Budget(max_steps=1), clock=FixedClock(), ids=SequentialIds()
    )
    parts = [] if part is None else [LOOK, loose_part(part)]
    try:
        events = [event async for event in agent.run(parts)]
    except Exception as error:
        return Attempt(calls=len(model.requests), error=error)
    return Attempt(calls=len(model.requests), events=events)


def image(media_type: str, **more: JsonValue) -> JsonValue:
    """Return an image part's JSON, inline by default."""
    return {"type": "image", "mediaType": media_type, **(more or {"data": PNG_DATA})}


def file(media_type: str, **more: JsonValue) -> JsonValue:
    """Return a file part's JSON, inline by default."""
    return {"type": "file", "mediaType": media_type, **(more or {"data": PNG_DATA})}


def url(value: str) -> JsonValue:
    """Return an image part's JSON by URL."""
    return image("image/png", url=value)


class MediaInputTest(OfflineAsyncTestCase):
    """Run input parts."""

    async def rule(
        self, allowed: Sequence[JsonValue], refused: Sequence[JsonValue], message: str
    ) -> None:
        """Expect every allowed part to run, and every refused one to raise naming part 1."""
        for part in allowed:
            outcome = await attempt(part)
            self.assertEqual(outcome.calls, 1, part)
            assert outcome.events is not None
            self.assertEqual(outcome.events[-1], RunFinished(stop_reason="end", output="ok"))
        for part in refused:
            outcome = await attempt(part)
            self.assertIsInstance(outcome.error, LugosConfigError, part)
            self.assertIn(f"run input part 1: {message}", str(outcome.error), part)
            self.assertEqual(outcome.calls, 0, part)
            self.assertIsNone(outcome.events, part)

    async def test_media_types(self) -> None:
        """FR-MED2: given the four image types as image and application/pdf as file, then
        image/svg+xml, image/bmp, application/pdf as image, image/png as file, text/plain as file
        and an empty media type, when agent.run(parts) is called, then the allowed parts run, and
        each refused one throws LugosConfigError naming the part index and the rule, with no
        event and no model call
        """
        allowed = [image(each) for each in ("image/png", "image/jpeg", "image/gif", "image/webp")]
        await self.rule(
            [*allowed, file("application/pdf")],
            [image("image/svg+xml"), image("image/bmp"), image("application/pdf"), image("")],
            "an image's mediaType must be image/png, image/jpeg, image/gif or image/webp, not ",
        )
        await self.rule(
            [],
            [file("image/png"), file("text/plain"), file("")],
            "a file's mediaType must be application/pdf, not ",
        )
        await self.rule(
            [],
            [{"type": "audio", "mediaType": "audio/wav", "data": PNG_DATA}],
            "type must be text, image or file",
        )

    async def test_base64(self) -> None:
        """FR-MED3: given data iVBORw0KGgo= and AAAA, then an empty string, a newline inside, a
        data:image/png;base64, prefix, the URL-safe -_ and AAA without padding, when
        agent.run(parts) is called, then the first two run and each other one throws
        LugosConfigError naming the part index and the rule, with no event and no model call
        """
        await self.rule(
            [image("image/png", data="iVBORw0KGgo="), image("image/png", data="AAAA")],
            [
                image("image/png", data=value)
                for value in (
                    "",
                    "iVBO\nRw0KGgo=",
                    f"data:image/png;base64,{PNG_DATA}",
                    "ab-_",
                    "AAA",
                )
            ],
            "data must be padded base64 (RFC 4648 §4) with no whitespace and no data: prefix",
        )

    async def test_urls_and_shapes(self) -> None:
        """FR-MED4: given https://example.test/a.png?sig=x, then http:, data:, file: and relative
        URLs, a URL with userinfo, both data and url, neither, an empty list and an empty
        filename, when agent.run(parts) is called, then the first runs and each other one throws
        LugosConfigError naming the part index and the rule, with no event and no model call
        """
        await self.rule(
            [url("https://example.test/a.png?sig=x")],
            [
                url("http://example.test/a.png"),
                url("data:image/png;base64,AAAA"),
                url("file:///a.png"),
                url("/a.png"),
            ],
            "url must be an absolute https: URL",
        )
        await self.rule(
            [],
            [url("https://u:p@example.test/a.png"), url("https://u@example.test/a.png")],
            "url must hold no user or password",
        )
        await self.rule(
            [],
            [image("image/png", url="https://example.test/a.png", data=PNG_DATA)],
            "a part holds exactly one of data and url, not both",
        )
        await self.rule(
            [],
            [{"type": "file", "mediaType": "application/pdf"}],
            "a part holds exactly one of data and url, not neither",
        )
        await self.rule(
            [file("application/pdf", data=PNG_DATA, filename="report.pdf")],
            [file("application/pdf", data=PNG_DATA, filename="")],
            "filename must not be empty",
        )
        empty = await attempt(None)
        self.assertIsInstance(empty.error, LugosConfigError)
        self.assertIn("run input: a list of parts must not be empty", str(empty.error))
        self.assertEqual(empty.calls, 0)
        self.assertIsNone(empty.events)

    async def test_media_tokens_in_input(self) -> None:
        """FR-MED18: given maxInputTokens 5,000, one inline 1 MB PNG and the default mediaTokens,
        then the same with mediaTokens 6,000, when agent.run runs two steps, then the first makes
        both model calls, its bound counting the image as mediaTokens plus its text bytes each
        step, and the second stops with budget before the first model call
        """
        self.assertEqual(MEDIA_TOKENS, 2000)
        # 1,048,578 bytes once decoded; lugos never decodes them.
        data = "AAAA" * 349_526
        parts = [TextPart(text="What is this?"), ImagePart(media_type="image/png", data=data)]

        def look_execute(_input: object, _ctx: ToolContext) -> JsonValue:
            return "seen"

        look = Tool[object](
            name="look",
            description="Looks.",
            input_schema={"type": "object"},
            effect="read",
            execute=look_execute,
        )

        async def run(budget: Budget) -> tuple[ScriptedModel, AgentEvent]:
            model = ScriptedModel([tool_turn([("c1", "look", "{}")]), text_turn(["A chart."])])
            agent = define_agent(
                name="a",
                model=model,
                tools=[look],
                budget=budget,
                clock=FixedClock(),
                ids=SequentialIds(),
            )
            events = [event async for event in agent.run(parts)]
            return model, events[-1]

        allowed, last = await run(Budget(max_steps=2, max_input_tokens=5000))
        self.assertEqual(len(allowed.requests), 2)
        self.assertEqual(last, RunFinished(stop_reason="end", output="A chart."))
        bounds: list[int] = []
        for request in allowed.requests:
            # The bound: the request's JSON bytes with the payload left out, plus MEDIA_TOKENS.
            bare = tuple(
                UserMessage(content=(each.content[0], ImagePart(media_type="image/png")))
                if isinstance(each, UserMessage)
                else each
                for each in request.messages
            )
            bound = request_byte_length(
                replace(request, messages=bare, max_output_tokens=None), media_tokens=0
            )
            bound += MEDIA_TOKENS
            bounds.append(bound)
            self.assertEqual(request_byte_length(replace(request, max_output_tokens=None)), bound)
            self.assertEqual(
                request_byte_length(replace(request, max_output_tokens=None), media_tokens=10),
                bound - MEDIA_TOKENS + 10,
            )
        # The core's count each step is that bound: exactly the tokens left passes, one fewer
        # stops.
        exact = 10 + bounds[1]
        self.assertEqual(
            len((await run(Budget(max_steps=2, max_input_tokens=exact)))[0].requests), 2
        )
        short, last = await run(Budget(max_steps=2, max_input_tokens=exact - 1))
        self.assertEqual(len(short.requests), 1)
        self.assertEqual(last, RunFinished(stop_reason="budget"))
        self.assertLess(bounds[0], 5000)

        refused, last = await run(Budget(max_steps=2, max_input_tokens=5000, media_tokens=6000))
        self.assertEqual(len(refused.requests), 0)
        self.assertEqual(last, RunFinished(stop_reason="budget"))

    async def test_media_tokens_in_tool_content(self) -> None:
        """FR-MED18: given maxInputTokens 5,000, mediaTokens 300 and a tool returning tool
        content with an inline 1 MB PNG, when agent.run runs two steps, then the second model call
        is made, the core counting the image as mediaTokens, not its base64 bytes, so its bound is
        requestByteLength(request, { mediaTokens: 300 }): exactly the tokens left passes, one
        fewer stops
        """
        # 1,048,578 bytes once decoded, 1,398,104 in base64: far above the budget.
        data = "AAAA" * 349_526

        def chart_execute(_input: object, _ctx: ToolContext) -> object:
            return tool_content([ImagePart(media_type="image/png", data=data)], {"bars": 3})

        chart = Tool[object](
            name="chart",
            description="Draws a chart.",
            input_schema={"type": "object"},
            effect="read",
            execute=chart_execute,
        )

        async def run(max_input_tokens: int) -> tuple[ScriptedModel, AgentEvent]:
            model = ScriptedModel([tool_turn([("c1", "chart", "{}")]), text_turn(["Three bars."])])
            agent = define_agent(
                name="a",
                model=model,
                tools=[chart],
                budget=Budget(max_steps=2, max_input_tokens=max_input_tokens, media_tokens=300),
                clock=FixedClock(),
                ids=SequentialIds(),
            )
            events = [event async for event in agent.run("Draw it.")]
            return model, events[-1]

        allowed, last = await run(5000)
        self.assertEqual(len(allowed.requests), 2)
        self.assertEqual(last, RunFinished(stop_reason="end", output="Three bars."))
        second = replace(allowed.requests[1], max_output_tokens=None)
        self.assertIn(data, repr(second.messages))
        bound = request_byte_length(second, media_tokens=300)
        self.assertLess(bound, 5000 - 10)
        # The first model call reported 10 input tokens; the second's bound is the core's count.
        self.assertEqual(len((await run(10 + bound))[0].requests), 2)
        short, last = await run(10 + bound - 1)
        self.assertEqual(len(short.requests), 1)
        self.assertEqual(last, RunFinished(stop_reason="budget"))
