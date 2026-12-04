# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Keep a run as JSON.

Task: store what a run did, and read it back, in the JSON forms every lugos implementation
shares (camelCase keys, `type` tags, absent fields left out), so that a record written here is
read by another language. Each `*_to_json` function returns plain data for `json.dumps`; each
`*_from_json` function reads it back and raises `LugosError` `wire_invalid` for any other form.
Guide: python/core/README.md, "JSON forms".
"""

import json
from collections.abc import AsyncIterator, Sequence

from lugos.core import (
    UNSET,
    AbortSignal,
    Absent,
    ApprovalRequest,
    Approved,
    Budget,
    Coded,
    ConversationRef,
    ErrorEnd,
    FinishPart,
    FinishReason,
    Interrupted,
    JournaledOutcome,
    JournalEntry,
    JsonValue,
    LugosError,
    Message,
    MessagePart,
    ModelRequest,
    ModelStreamPart,
    PartialUsage,
    ReportedUsage,
    Returned,
    RunEnd,
    RunRecord,
    RunStatus,
    StopEnd,
    TextDeltaPart,
    Threw,
    Tool,
    ToolCall,
    ToolCallPart,
    ToolContext,
    ToolResult,
    ToolResultKind,
    ToolResultPart,
    ToolResultReported,
    Unset,
    Usage,
    approval_answer_from_json,
    approval_answer_to_json,
    approval_record_from_json,
    approval_record_to_json,
    approval_request_from_json,
    approval_request_to_json,
    define_agent,
    event_from_json,
    event_to_json,
    journal_entry_from_json,
    journal_entry_to_json,
    message_from_json,
    message_to_json,
    part_from_json,
    part_to_json,
    partial_usage_from_json,
    partial_usage_to_json,
    result_to_json,
    run_end_from_json,
    run_end_to_json,
    run_record_from_json,
    run_record_to_json,
    serializable_error_from_json,
    serializable_error_to_json,
    stream_part_from_json,
    stream_part_to_json,
    to_serializable_error,
    tool_call_from_json,
    tool_call_to_json,
    tool_result_from_json,
    tool_result_to_json,
    usage_from_json,
    usage_to_json,
)
from lugos.testing import OfflineAsyncTestCase

TURNS: list[list[ModelStreamPart]] = [
    [
        ToolCall(call_id="c1", name="refund", input='{"order":"A-1"}'),
        FinishPart(
            finish_reason=FinishReason(unified="tool-calls"),
            usage=ReportedUsage(input_tokens=40, output_tokens=9),
        ),
    ],
    [
        TextDeltaPart(delta="Refunded."),
        FinishPart(
            finish_reason=FinishReason(unified="stop"),
            usage=ReportedUsage(input_tokens=50, output_tokens=3),
        ),
    ],
]


class Scripted:
    """A model that answers each model call with the next turn."""

    id = "test:scripted"

    def __init__(self) -> None:
        """Start at the first turn."""
        self.calls = 0

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield the next turn."""
        self.calls += 1
        for part in TURNS[self.calls - 1]:
            yield part


def round_trip(value: JsonValue) -> JsonValue:
    """Write `value` as JSON text and read it back, as a file or a database would."""
    text = json.dumps(value)
    parsed: JsonValue = json.loads(text)
    return parsed


class KeepARunAsJsonTest(OfflineAsyncTestCase):
    """Keep a run as JSON."""

    async def test_events_and_result(self) -> None:
        """given an agent run that needs an approval, when its events, its interrupt and the
        approval are kept as JSON, then each reads back equal, in the reference's forms
        """

        def refund(_input: object, _ctx: ToolContext) -> JsonValue:
            return {"refunded": True}

        agent = define_agent(
            name="support",
            model=Scripted(),
            budget=Budget(max_steps=2),
            tools=[
                Tool[object](
                    name="refund",
                    description="Refund an order.",
                    input_schema={"type": "object"},
                    effect="write",
                    execute=refund,
                    needs_approval=True,
                )
            ],
        )
        run = agent.run("Refund order A-1.")
        events = [event async for event in run]
        stored = [round_trip(event_to_json(event)) for event in events]
        self.assertEqual([event_from_json(value) for value in stored], events)
        ended = round_trip(result_to_json(await run.result))
        self.assertEqual(ended["stopReason"] if isinstance(ended, dict) else None, "interrupted")

        interrupt = events[-2]
        assert isinstance(interrupt, Interrupted)
        request: ApprovalRequest = interrupt.request
        self.assertEqual(
            approval_request_from_json(round_trip(approval_request_to_json(request))), request
        )
        self.assertEqual(approval_request_to_json(request)["reason"], request.reason)
        answer = Approved()
        self.assertEqual(approval_answer_to_json(answer), {"answer": "approved"})
        self.assertEqual(
            approval_answer_from_json(round_trip(approval_answer_to_json(answer))), answer
        )

        resumed = agent.run(resume=interrupt.state, approvals={request.request_id: answer})
        results = [event async for event in resumed if isinstance(event, ToolResultReported)]
        result: ToolResult = results[0].result
        kind: ToolResultKind = result.kind
        self.assertEqual(kind, "value")
        self.assertEqual(tool_result_from_json(round_trip(tool_result_to_json(result))), result)
        self.assertEqual(
            tool_result_to_json(result),
            {"callId": "c1", "name": "refund", "kind": "value", "output": {"refunded": True}},
        )
        usage: Usage = (await resumed.result).usage
        self.assertEqual(usage_from_json(round_trip(usage_to_json(usage))), usage)
        self.assertEqual(usage_to_json(usage), {"inputTokens": 50, "outputTokens": 3})

    def test_messages_parts_and_calls(self) -> None:
        """given the messages of a conversation, their parts, a tool call and the parts a model
        streams, when they are kept as JSON, then each reads back equal
        """
        call = ToolCall(call_id="c1", name="refund", input='{"order":"A-1"}')
        self.assertEqual(
            tool_call_to_json(call), {"callId": "c1", "name": "refund", "input": '{"order":"A-1"}'}
        )
        self.assertEqual(tool_call_from_json(round_trip(tool_call_to_json(call))), call)
        message_json: JsonValue = {
            "role": "assistant",
            "content": [
                {"type": "text", "text": "Refunding."},
                {"type": "tool-call", "callId": "c1", "name": "refund", "input": "{}"},
            ],
        }
        message: Message = message_from_json(message_json)
        self.assertEqual(message_to_json(message), message_json)
        parts: Sequence[MessagePart] = [
            part_from_json({"type": "tool-call", "callId": "c1", "name": "refund", "input": "{}"}),
            part_from_json(
                {
                    "type": "tool-result",
                    "callId": "c1",
                    "name": "refund",
                    "kind": "value",
                    "output": 1,
                }
            ),
        ]
        self.assertIsInstance(parts[0], ToolCallPart)
        self.assertIsInstance(parts[1], ToolResultPart)
        self.assertEqual([part_from_json(round_trip(part_to_json(part))) for part in parts], parts)
        for part in TURNS[0]:
            self.assertEqual(stream_part_from_json(round_trip(stream_part_to_json(part))), part)

    def test_a_durable_record(self) -> None:
        """given a run record with its journal and its end, and an approval record, when they are
        kept as JSON, then each reads back equal; a form that is not the reference's raises
        wire_invalid
        """
        record_json: JsonValue = {
            "runId": "run-1",
            "status": "ended",
            "version": 2,
            "state": {
                "agent": "support",
                "approvals": [],
                "messages": [{"role": "user", "content": [{"type": "text", "text": "Hi."}]}],
                "pendingToolCalls": [],
                "runId": "run-1",
                "step": 1,
                "toolResults": [],
                "usage": {"inputTokens": 10, "outputTokens": 2},
                "version": 1,
                "conversation": {"id": "conv-1", "input": "Hi."},
            },
            "journal": [
                {"key": "run-1:1:0", "outcome": {"type": "returned", "value": {"ok": True}}},
                {"key": "run-1:1:1"},
            ],
            "end": {"stopReason": "end", "output": "Hello."},
        }
        record: RunRecord = run_record_from_json(record_json)
        status: RunStatus = record.status
        thread: ConversationRef | None = record.state.conversation
        self.assertEqual(thread, ConversationRef(id="conv-1", input="Hi."))
        self.assertEqual(status, "ended")
        self.assertEqual(run_record_to_json(record), record_json)
        entry: JournalEntry = record.journal[0]
        outcome: JournaledOutcome | None = entry.outcome
        self.assertEqual(outcome, Returned(value={"ok": True}))
        self.assertIsNone(record.journal[1].outcome)
        self.assertEqual(journal_entry_from_json(round_trip(journal_entry_to_json(entry))), entry)
        coded = JournalEntry(key="k", outcome=Coded(code="tool_failed", message="down"))
        threw = JournalEntry(key="k", outcome=Threw(error=to_serializable_error(ValueError("no"))))
        for each in (coded, threw):
            self.assertEqual(journal_entry_from_json(round_trip(journal_entry_to_json(each))), each)
        ends: list[RunEnd] = [
            StopEnd(stop_reason="end", output="Hello."),
            ErrorEnd(error=to_serializable_error(RuntimeError("model down"))),
        ]
        for end in ends:
            self.assertEqual(run_end_from_json(round_trip(run_end_to_json(end))), end)
        error = to_serializable_error(RuntimeError("model down"))
        self.assertEqual(
            serializable_error_to_json(error), {"name": "RuntimeError", "message": "model down"}
        )
        self.assertEqual(serializable_error_from_json(serializable_error_to_json(error)), error)
        spent = PartialUsage(input_tokens=7, estimated=True)
        self.assertEqual(partial_usage_to_json(spent), {"inputTokens": 7, "estimated": True})
        self.assertEqual(partial_usage_from_json(partial_usage_to_json(spent)), spent)
        approval_json: JsonValue = {
            "assignees": ["ops"],
            "createdAt": 1767225600000,
            "expiresAt": 1767229200000,
            "requestId": "id-3",
            "runId": "run-1",
            "status": "pending",
            "version": 0,
        }
        self.assertEqual(
            approval_record_to_json(approval_record_from_json(approval_json)), approval_json
        )
        absent: Absent = UNSET
        self.assertIsInstance(absent, Unset)
        self.assertIs(StopEnd(stop_reason="end").output, UNSET)
        with self.assertRaises(LugosError) as raised:
            run_record_from_json({"runId": "run-1", "status": "paused"})
        self.assertEqual(raised.exception.code, "wire_invalid")
