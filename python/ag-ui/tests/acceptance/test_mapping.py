# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/ag-ui/test/acceptance/mapping.test.ts
"""The AG-UI mapping and its SSE framing (ADR 0006, sections 3 and 4): FR-AG1 to FR-AG3.

Through the package's entry point and the support client. The reference also parses each event
with the AG-UI schema; Python has no JSON-schema validator, so the `interop` stage validates
Python's streams against `conformance/ag-ui/schema.json` (FR-PRO8), and here `verify` checks
each stream as the official client does.
"""

import json
from collections.abc import Callable, Iterable, Mapping, Sequence

from lugos.ag_ui import (
    AguiStart,
    AguiStartContext,
    Serve,
    agui_event_to_json,
    agui_events,
    agui_handler,
)
from lugos.core import (
    AbortController,
    AbortSignal,
    Agent,
    AgentEvent,
    AssistantMessage,
    Budget,
    Decision,
    DecisionMade,
    Deny,
    Guide,
    HttpResponse,
    JsonValue,
    Middleware,
    Proceed,
    ReportedUsage,
    RunFinished,
    StepContext,
    StopReason,
    TextDelta,
    ToolCall,
    ToolMessage,
    UsageReported,
    json_text,
    result_from_events,
    usage_to_json,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.client import (
    Frame,
    client_run,
    content_type,
    parse_frames,
    read_text,
    run_body,
    run_request,
    types_of,
)
from ..support.runs import (
    Scripted,
    UntilAborted,
    agent_over,
    collect,
    failure,
    reply,
    run_id_of,
    scripted,
    tool,
)


def _start(_ctx: AguiStartContext) -> AguiStart:
    return AguiStart(input="Question")


def _serve(agent: Agent) -> Serve:
    """Return a handler that starts every run with the same input."""
    return agui_handler(agent=agent, start=_start)


async def _served(
    agent: Agent, signal: AbortSignal | None = None
) -> tuple[HttpResponse, str, list[Frame]]:
    """Return the response, text and frames of one served run, read raw."""
    response = await _serve(agent)(
        run_request(run_body("t1", "r1")), signal or AbortController().signal
    )
    text = await read_text(response)
    return response, text, parse_frames(text)


def _mapped(events: Iterable[AgentEvent]) -> list[dict[str, JsonValue]]:
    """Map `events` with the client's ids t1 and r1, in their JSON form."""
    return [
        agui_event_to_json(event)
        for event in agui_events(events=events, thread_id="t1", run_id="r1")
    ]


def _header(response: HttpResponse, name: str) -> str | None:
    """Return a response header, whatever the case of its name."""
    found = [value for key, value in response.headers.items() if key.lower() == name]
    return found[0] if found else None


def _assert_matches(actual: JsonValue | Frame, expected: JsonValue) -> None:
    """Fail unless `actual` matches `expected` as `toMatchObject` does: objects as subsets."""
    if isinstance(expected, dict):
        if not isinstance(actual, Mapping):
            raise AssertionError(f"{actual!r} is not an object like {expected!r}")
        for key, value in expected.items():
            if key not in actual:
                raise AssertionError(f"{key!r} is missing from {actual!r}")
            _assert_matches(actual[key], value)
    elif isinstance(expected, list):
        if not isinstance(actual, list) or len(actual) != len(expected):
            raise AssertionError(f"{actual!r} does not match {expected!r}")
        for item, wanted in zip(actual, expected, strict=True):
            _assert_matches(item, wanted)
    elif actual != expected:
        raise AssertionError(f"{actual!r} != {expected!r}")


DELTAS = ["Line one\n\nline two", "\r\n", "a\u2028b", "data: not a frame", "café 🌍 日本語"]


def _first_run() -> Agent:
    return scripted(
        [
            reply(DELTAS, [("call-1", "lookup", '{"q":"x"}')]),
            reply(["Done."], [], ReportedUsage(input_tokens=20, output_tokens=3)),
        ],
        tools=[tool("lookup", {"hits": 2})],
    ).agent


class MappingTest(OfflineAsyncTestCase):
    """FR-AG1: the mapping of a run that succeeds, and its framing."""

    async def test_fr_ag1(self) -> None:
        """FR-AG1: given a scripted run with client ids t1 and r1, whose first reply streams
        awkward text and calls a tool and whose second ends, and a variant without usage, when
        aguiEvents maps it twice and it is served and read by the client, then the mappings are
        identical and ordered, carry both run ids, each model call's usage, a success with the
        output and RunResult's usage, pass the schema, are framed one per data line, and the
        client completes
        """
        events = await collect(_first_run().run("Question"))
        mapped = _mapped(events)
        self.assertEqual(_mapped(events), mapped)
        self.assertEqual(
            types_of([*mapped]),
            [
                "RUN_STARTED",
                "STEP_STARTED",
                "TEXT_MESSAGE_START",
                *["TEXT_MESSAGE_CONTENT" for _ in DELTAS],
                "TEXT_MESSAGE_END",
                "CUSTOM",
                "TOOL_CALL_START",
                "TOOL_CALL_ARGS",
                "TOOL_CALL_END",
                "TOOL_CALL_RESULT",
                "STEP_FINISHED",
                "STEP_STARTED",
                "TEXT_MESSAGE_START",
                "TEXT_MESSAGE_CONTENT",
                "TEXT_MESSAGE_END",
                "CUSTOM",
                "STEP_FINISHED",
                "RUN_FINISHED",
            ],
        )
        self.assertEqual(
            mapped[0],
            {
                "type": "RUN_STARTED",
                "threadId": "t1",
                "runId": "r1",
                "protocolVersion": "1.0",
                "metadata": {"lugos": {"runId": run_id_of(events)}},
            },
        )
        usages = [event.usage for event in events if isinstance(event, UsageReported)]
        self.assertEqual(
            [event for event in mapped if event["type"] == "CUSTOM"],
            [
                {"type": "CUSTOM", "name": "lugos.usage", "value": {"usage": usage_to_json(usage)}}
                for usage in usages
            ],
        )
        result = result_from_events(events)
        self.assertFalse(result.usage.estimated)
        self.assertEqual(
            mapped[-1],
            {
                "type": "RUN_FINISHED",
                "threadId": "t1",
                "runId": "r1",
                "outcome": {"type": "success"},
                "result": result.output,
                "usage": [
                    {
                        "inputTokens": result.usage.input_tokens,
                        "outputTokens": result.usage.output_tokens,
                    }
                ],
                "metadata": {"lugos": {"stopReason": "end"}},
            },
        )

        variant_events = await collect(scripted([reply(["Hi."], [], None)]).agent.run("Q"))
        self.assertTrue(result_from_events(variant_events).usage.estimated)
        variant = _mapped(variant_events)
        self.assertEqual(variant[-1]["type"], "RUN_FINISHED")
        self.assertNotIn("usage", variant[-1])
        # The schema check: the interop stage validates Python's streams against
        # `conformance/ag-ui/schema.json` (FR-PRO8); `client_run` below verifies the sequence.

        response, text, frames = await _served(_first_run())
        self.assertEqual(content_type(response), "text/event-stream")
        self.assertEqual(_header(response, "cache-control"), "no-cache")
        self.assertEqual(text.split("\n\n")[:-1], [f"data: {json_text(event)}" for event in mapped])
        self.assertEqual(frames, mapped)

        client = await client_run(_serve(_first_run()), run_body("t1", "r1"))
        self.assertEqual(client.frames[-1]["type"], "RUN_FINISHED")
        self.assertEqual(client.result, "Done.")
        self.assertEqual(client.last_text, "Done.")


_CALL = ("call-1", "lookup")
_LOOKUP = tool("lookup")


def _deny_reply(_ctx: StepContext, _message: AssistantMessage) -> Decision:
    return Deny(reason="Not this.")


Cancelling = Callable[[Callable[[], None]], Agent]
"""Return an agent whose run ends cancelled; the argument stops the run."""

_CANCELLING: Sequence[tuple[StopReason, Cancelling]] = (
    (
        "max_steps",
        lambda _abort: (
            scripted(
                [reply(["Looking."], [_CALL]), reply(["Never."])],
                tools=[_LOOKUP],
                budget=Budget(max_steps=1),
            ).agent
        ),
    ),
    (
        "budget",
        lambda _abort: (
            scripted(
                [reply(["Looking."], [_CALL]), reply(["Never."])],
                tools=[_LOOKUP],
                budget=Budget(max_steps=5, max_input_tokens=300),
            ).agent
        ),
    ),
    ("aborted", lambda abort: agent_over(UntilAborted("Partial", abort))),
    (
        "denied",
        lambda _abort: (
            scripted(
                [reply(["Looking."], [_CALL])],
                tools=[_LOOKUP],
                middleware=[Middleware(after_model=_deny_reply)],
            ).agent
        ),
    ),
)


SENTINEL = "SENTINEL-provider-internals-7f3a"


def _failing_run(request_sent: bool) -> Agent:
    return scripted(
        [reply(["Looking."], [_CALL]), failure(SENTINEL, request_sent)], tools=[_LOOKUP]
    ).agent


class EndingsTest(OfflineAsyncTestCase):
    """FR-AG2: runs that end cancelled or failed."""

    def _expect_cancelled(self, events: Sequence[Mapping[str, JsonValue]], stop: str) -> None:
        """Check the run ends cancelled with `stop`, after closing every message and step."""
        types = types_of([*events])
        self.assertIn("TEXT_MESSAGE_START", types)
        self.assertIn("STEP_STARTED", types)
        self.assertEqual(types.count("TEXT_MESSAGE_END"), types.count("TEXT_MESSAGE_START"))
        self.assertEqual(types.count("STEP_FINISHED"), types.count("STEP_STARTED"))
        self.assertEqual(types.index("RUN_FINISHED"), len(types) - 1)
        _assert_matches(
            events[-1],
            {"outcome": {"type": "cancelled"}, "metadata": {"lugos": {"stopReason": stop}}},
        )

    async def test_fr_ag2(self) -> None:
        """FR-AG2: given runs ending with max_steps, budget, aborted during a text stream and
        denied, a run whose second model call fails unsent with a sentinel and provider_error,
        and a variant that fails sent without usage, when they are mapped and served, then the
        first four end cancelled with their stop reason after closing every message and step,
        the failure ends with a fixed RUN_ERROR carrying RunResult usage and nothing after it and
        no sentinel, the variant has no usage, and the client completes each stream
        """
        for stop_reason, agent in _CANCELLING:
            with self.subTest(stop_reason):
                controller = AbortController()
                events = await collect(
                    agent(controller.abort).run("Question", signal=controller.signal)
                )
                self._expect_cancelled(_mapped(events), stop_reason)

                request = AbortController()
                served = await _served(agent(request.abort), request.signal)
                self._expect_cancelled(served[2], stop_reason)
                client = AbortController()
                read = await client_run(
                    _serve(agent(client.abort)), run_body("t1", "r1"), client.signal
                )
                self._expect_cancelled(read.frames, stop_reason)

        events = await collect(_failing_run(False).run("Question"))
        result = result_from_events(events)
        self.assertFalse(result.usage.estimated)
        mapped = _mapped(events)
        run_error: dict[str, JsonValue] = {
            "type": "RUN_ERROR",
            "message": "The run failed (provider_error).",
            "code": "provider_error",
            "usage": [
                {
                    "inputTokens": result.usage.input_tokens,
                    "outputTokens": result.usage.output_tokens,
                }
            ],
        }
        self.assertEqual(mapped[-1], run_error)
        self.assertEqual(_mapped([*events, RunFinished(stop_reason="end")]), mapped)
        self.assertNotIn(SENTINEL, json.dumps(mapped))
        _response, text, frames = await _served(_failing_run(False))
        self.assertEqual(frames, mapped)
        self.assertNotIn(SENTINEL, text)
        read = await client_run(_serve(_failing_run(False)), run_body("t1", "r1"))
        self.assertEqual(read.frames[-1], run_error)

        variant_events = await collect(_failing_run(True).run("Question"))
        self.assertTrue(result_from_events(variant_events).usage.estimated)
        variant = _mapped(variant_events)
        self.assertEqual(
            variant[-1],
            {
                "type": "RUN_ERROR",
                "message": "The run failed (provider_error).",
                "code": "provider_error",
            },
        )
        _response, served_text, served_frames = await _served(_failing_run(True))
        self.assertEqual(served_frames[-1], variant[-1])
        self.assertNotIn(SENTINEL, served_text)
        read = await client_run(_serve(_failing_run(True)), run_body("t1", "r1"))
        self.assertEqual(read.frames[-1], variant[-1])


AFTER_SENTINEL = "SENTINEL-after-model-feedback-91c2"


def _before_tool(_ctx: StepContext, call: ToolCall) -> Decision:
    if call.name == "remove":
        return Deny(reason="DENY-REASON")
    if call.name == "nudge":
        return Guide(feedback="GUIDE-FEEDBACK")
    return Proceed()


def _after_model(ctx: StepContext, _message: AssistantMessage) -> Decision:
    return Guide(feedback=AFTER_SENTINEL) if ctx.step == 2 else Proceed()


def _tool_run() -> Scripted:
    return scripted(
        [
            reply([], [("call-deny", "remove"), ("call-guide", "nudge"), ("call-crash", "crash")]),
            reply(["Here is a draft."], [("call-guided", "lookup")]),
            reply(["Final."]),
        ],
        tools=[tool("remove"), tool("nudge"), tool("crash", {}, "CRASH-MESSAGE"), _LOOKUP],
        middleware=[Middleware(before_tool=_before_tool, after_model=_after_model)],
    )


class ToolResultsTest(OfflineAsyncTestCase):
    """FR-AG3: tool results as the model receives them, and a discarded reply."""

    async def test_fr_ag3(self) -> None:
        """FR-AG3: given a run with a beforeTool deny, a beforeTool guide and a throwing tool,
        then a streamed reply calling a tool that afterModel guides with a sentinel, then a
        second reply, when it is mapped and served, then each TOOL_CALL_RESULT content is the
        JSON text of what the model receives, the guided message ends normally and is followed
        by lugos.discarded right at the decision, its tool call produces no event, the sentinel
        is in no frame, and the client completes
        """
        run = _tool_run()
        events = await collect(run.agent.run("Question"))
        mapped = _mapped(events)

        received = {
            part.call_id: json_text(part.output)
            for message in run.model.requests[1].messages
            if isinstance(message, ToolMessage)
            for part in message.content
        }
        results = [event for event in mapped if event["type"] == "TOOL_CALL_RESULT"]
        self.assertEqual(
            [event["toolCallId"] for event in results], ["call-deny", "call-guide", "call-crash"]
        )
        for event in results:
            self.assertEqual(event["content"], received.get(str(event["toolCallId"])))
        self.assertRegex(
            ",".join(str(event["content"]) for event in results),
            r"DENY-REASON.*GUIDE-FEEDBACK.*CRASH-MESSAGE",
        )

        decision_at = next(
            index
            for index, event in enumerate(events)
            if isinstance(event, DecisionMade) and event.hook == "afterModel"
        )
        guided = next(
            event.message_id
            for event in events
            if isinstance(event, TextDelta) and event.delta == "Here is a draft."
        )
        before = _mapped(events[:decision_at])
        self.assertIn({"type": "TEXT_MESSAGE_END", "messageId": guided}, before)
        self.assertEqual(
            _mapped(events[: decision_at + 1])[len(before) :],
            [{"type": "CUSTOM", "name": "lugos.discarded", "value": {"messageId": guided}}],
        )
        guided_calls = [event for event in mapped if event.get("toolCallId") == "call-guided"]
        self.assertEqual(guided_calls, [])
        self.assertNotIn(AFTER_SENTINEL, json.dumps(mapped))

        _response, text, frames = await _served(_tool_run().agent)
        self.assertEqual(frames, mapped)
        self.assertNotIn(AFTER_SENTINEL, text)
        client = await client_run(_serve(_tool_run().agent), run_body("t1", "r1"))
        self.assertEqual(client.result, "Final.")
