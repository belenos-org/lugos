# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/ag-ui/test/acceptance/answer-channel.test.ts
"""Tool-only answer mode and held text, served (ADR 0007): FR-TC7 and FR-HT3.

Through the package's entry point and the support client. Each test checks the very body the
client read, frame by frame, so that a sentinel cannot hide in a frame the client drops.
"""

from lugos.ag_ui import AguiStart, AguiStartContext, agui_handler
from lugos.core import (
    Agent,
    AssistantMessage,
    Decision,
    Guide,
    JsonValue,
    Middleware,
    Proceed,
    StepContext,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.client import ClientRun, Frame, client_run, run_body, types_of
from ..support.runs import reply, scripted, tool


def _start(_ctx: AguiStartContext) -> AguiStart:
    return AguiStart(input="Question")


async def _client_run(agent: Agent) -> ClientRun:
    """Serve `agent` with the same input every time, run it by the client and record it."""
    return await client_run(agui_handler(agent=agent, start=_start), run_body("t1", "r1"))


def _is_text(frame: Frame) -> bool:
    return str(frame["type"]).startswith("TEXT_MESSAGE_")


ANSWER_SENTINEL = "SENTINEL-answer-text-5c1e"
ONLY_SENTINEL = "SENTINEL-text-only-93fa"
ANSWER: JsonValue = {"title": "Final answer", "sources": ["doc-1"]}
GUIDED_SENTINEL = "SENTINEL-guided-reply-7d20"


def _answering() -> Agent:
    return scripted(
        [
            reply([], [("call-search", "search", '{"q":"x"}')]),
            reply(
                ["Here is ", f"{ANSWER_SENTINEL} ", "the answer."],
                [("call-answer", "answer", '{"title":"Final answer"}')],
            ),
        ],
        tools=[tool("search", {"hits": 1}), tool("answer", ANSWER)],
        end_on="answer",
    ).agent


def _text_only() -> Agent:
    return scripted(
        [reply(["Just ", f"{ONLY_SENTINEL} ", "text."])],
        tools=[tool("search", {"hits": 1}), tool("answer", ANSWER)],
        end_on="answer",
    ).agent


def _held_run() -> Agent:
    """Return the `'held'` run of FR-HT1, with a sentinel in the guided reply's text."""
    guided: list[bool] = []

    def after_model(_ctx: StepContext, _message: AssistantMessage) -> Decision:
        if guided:
            return Proceed()
        guided.append(True)
        return Guide(feedback="Look again.")

    return scripted(
        [
            reply(["Guided ", f"{GUIDED_SENTINEL} ", "text."], [("call-1", "look", "{}")]),
            reply(["Kept ", "reply ", "text."], [("call-2", "look", "{}")]),
            reply(["Done."]),
        ],
        tools=[tool("look", {"seen": True})],
        stream_text="held",
        middleware=[Middleware(after_model=after_model)],
    ).agent


def _step_of(frames: list[Frame], step: int) -> list[Frame]:
    """Return the frames from the `STEP_STARTED` of `step` up to the next `STEP_STARTED`."""
    at = next(
        (
            index
            for index, frame in enumerate(frames)
            if frame["type"] == "STEP_STARTED" and frame.get("stepName") == f"step-{step}"
        ),
        -1,
    )
    if at == -1:
        return []
    following = (
        index
        for index, frame in enumerate(frames)
        if index > at and frame["type"] == "STEP_STARTED"
    )
    end = next(following, len(frames))
    return frames[at:end]


class AnswerChannelTest(OfflineAsyncTestCase):
    """FR-TC7: the answer tool's value is the run's result, and no text is streamed."""

    async def test_tool_only_answer_mode(self) -> None:
        """FR-TC7: given an agent with endOn: 'answer', served: a run whose replies call search,
        then call answer with text holding a sentinel alongside the call; a run whose model
        replies with text only, holding a sentinel, when the client runs each, then no frame of
        either stream is a TEXT_MESSAGE_* event and neither sentinel appears in any frame; the
        first stream ends with RUN_FINISHED outcome success and result equal to the answer
        tool's value; the second ends with RUN_ERROR code tool_call_missing; the client
        completes both
        """
        # `client_run` verifies each stream as the official client does; the interop stage runs
        # that client on Python's streams (FR-PRO8).
        first = await _client_run(_answering())
        second = await _client_run(_text_only())

        for run in (first, second):
            self.assertEqual([frame for frame in run.frames if _is_text(frame)], [])
            self.assertNotIn(ANSWER_SENTINEL, run.text)
            self.assertNotIn(ONLY_SENTINEL, run.text)

        self.assertEqual(types_of(first.frames).count("TOOL_CALL_START"), 2)
        last = first.frames[-1]
        self.assertEqual(
            (last["type"], last.get("outcome"), last.get("result")),
            ("RUN_FINISHED", {"type": "success"}, ANSWER),
        )
        self.assertEqual(first.result, ANSWER)

        ended = second.frames[-1]
        self.assertEqual((ended["type"], ended.get("code")), ("RUN_ERROR", "tool_call_missing"))


class HeldTextTest(OfflineAsyncTestCase):
    """FR-HT3: a held run streams only the text it keeps, as one message."""

    async def test_held_text(self) -> None:
        """FR-HT3: given the 'held' run of FR-HT1, with a sentinel in the guided reply's text,
        served, when the client runs it, then the guided reply opens no TEXT_MESSAGE_START and
        no CUSTOM lugos.discarded is sent; the sentinel appears in no frame; the second reply's
        text comes as one TEXT_MESSAGE_START, one TEXT_MESSAGE_CONTENT and one TEXT_MESSAGE_END,
        before its TOOL_CALL_START; the client completes the stream
        """
        run = await _client_run(_held_run())
        frames = run.frames

        guided = _step_of(frames, 1)
        self.assertIn("CUSTOM", types_of(guided))
        self.assertEqual([frame for frame in guided if _is_text(frame)], [])
        discarded = [
            frame
            for frame in frames
            if frame["type"] == "CUSTOM" and frame.get("name") == "lugos.discarded"
        ]
        self.assertEqual(discarded, [])
        self.assertNotIn(GUIDED_SENTINEL, run.text)

        second = _step_of(frames, 2)
        kept = [frame for frame in second if _is_text(frame)]
        self.assertEqual(
            types_of(kept), ["TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_END"]
        )
        self.assertEqual(kept[1].get("delta"), "Kept reply text.")
        call = next(
            (
                index
                for index, frame in enumerate(second)
                if frame["type"] == "TOOL_CALL_START" and frame.get("toolCallId") == "call-2"
            ),
            -1,
        )
        end = next(
            (index for index, frame in enumerate(second) if frame["type"] == "TEXT_MESSAGE_END"),
            -1,
        )
        self.assertGreater(end, -1)
        self.assertGreater(call, end)

        self.assertEqual(run.result, "Done.")
