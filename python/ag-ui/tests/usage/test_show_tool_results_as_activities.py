# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/ag-ui/test/usage/show-tool-results-as-activities.test.ts
"""Task: show a rich view in the page for some events, such as a card for a tool's result.

The `activities` option turns an event into an `ACTIVITY_SNAPSHOT`, written right after that
event's own AG-UI events and before a terminal one. The README describes it ("The handler's
options"): https://github.com/belenos-org/lugos/tree/main/python/ag-ui/README.md
"""

import json

from lugos.ag_ui import (
    ActivitySnapshotEvent,
    AguiActivity,
    AguiStart,
    AguiStartContext,
    agui_handler,
)
from lugos.core import (
    AbortController,
    AgentEvent,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    JsonValue,
    RunFinished,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolResultReported,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model


def _forecast(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
    return {"city": "Lyon", "sky": "sunny", "high": 24}


def _time(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
    return {"time": "20:00"}


forecast: Tool[JsonValue] = Tool(
    name="forecast",
    description="Gives the weather forecast.",
    input_schema={"type": "object"},
    effect="read",
    execute=_forecast,
)
clock: Tool[JsonValue] = Tool(
    name="clock",
    description="Gives the time.",
    input_schema={"type": "object"},
    effect="read",
    execute=_time,
)


def cards(event: AgentEvent) -> AguiActivity | None:
    """Return a weather card for each forecast result, a summary when the run ends, else None."""
    if isinstance(event, ToolResultReported) and event.result.name == "forecast":
        return ActivitySnapshotEvent(
            message_id=f"card-{event.result.call_id}",
            activity_type="weather-card",
            content={"forecast": event.result.output},
            replace=True,
        )
    if isinstance(event, RunFinished):
        return ActivitySnapshotEvent(
            message_id="summary",
            activity_type="run-summary",
            content={"stopReason": event.stop_reason},
        )
    return None


def _start(_ctx: AguiStartContext) -> AguiStart:
    return AguiStart(input="Weather in Lyon tonight?")


class ShowingToolResultsAsActivitiesTest(OfflineAsyncTestCase):
    """Show tool results as activities."""

    async def test_cards(self) -> None:
        """given an activities function that renders forecast results, when a run calls forecast
        and clock, then exactly one weather card follows the forecast result, and the summary
        comes right before RUN_FINISHED
        """
        serve = agui_handler(
            agent=define_agent(
                name="weather",
                model=fake_model(
                    [
                        [
                            ToolCall(call_id="call-1", name="forecast", input='{"city":"Lyon"}'),
                            ToolCall(call_id="call-2", name="clock", input="{}"),
                            FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                        ],
                        [
                            TextDeltaPart(delta="Sunny, 24 degrees."),
                            FinishPart(finish_reason=FinishReason(unified="stop")),
                        ],
                    ]
                ),
                tools=[forecast, clock],
                budget=Budget(max_steps=4),
            ),
            start=_start,
            activities=cards,
        )

        response = await serve(
            HttpRequest(
                url="http://localhost/agents/weather/runs",
                method="POST",
                headers={"content-type": "application/json"},
                body=json.dumps(
                    {"threadId": "thread-1", "runId": "run-1", "messages": []}
                ).encode(),
            ),
            AbortController().signal,
        )
        text = b"".join([chunk async for chunk in response.body]).decode()
        frames: list[dict[str, JsonValue]] = [
            json.loads(frame[len("data: ") :])
            for frame in text.split("\n\n")
            if frame.startswith("data: ")
        ]

        types = [frame["type"] for frame in frames]
        result_at = next(
            index
            for index, frame in enumerate(frames)
            if frame["type"] == "TOOL_CALL_RESULT" and frame.get("toolCallId") == "call-1"
        )
        self.assertEqual(
            frames[result_at + 1],
            {
                "type": "ACTIVITY_SNAPSHOT",
                "messageId": "card-call-1",
                "activityType": "weather-card",
                "content": {"forecast": {"city": "Lyon", "sky": "sunny", "high": 24}},
                "replace": True,
            },
        )
        self.assertEqual(types.count("ACTIVITY_SNAPSHOT"), 2)
        # A terminal event stays last: the run's own activity comes just before it.
        summary, finished = frames[-2:]
        self.assertEqual(
            (summary["type"], summary["messageId"], summary["content"]),
            ("ACTIVITY_SNAPSHOT", "summary", {"stopReason": "end"}),
        )
        self.assertEqual(
            (finished["type"], finished["result"]), ("RUN_FINISHED", "Sunny, 24 degrees.")
        )
