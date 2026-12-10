# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The handler exchanges of `conformance/fixtures/ag-ui/handler.json`, served by Python.

Each exchange's `setup` names what the reference's generator served
(`scripts/conformance/wave4/ag-ui.ts`, `handlerFile`): the scripted turns, the tools (`publish`, a
`write` tool that needs approval and returns `{"published": true}`; `chart`, a read tool that
returns `{"bars": [1, 2]}`), the `expiresAt` its `interrupts` hook records, the pending requests or
the stored run its `resume` hook gives, and how `start` refuses. This module builds the same
handler from it and serves the recorded request.
"""

from collections.abc import AsyncIterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Never

from lugos.ag_ui import (
    ActivitySnapshotEvent,
    AguiActivity,
    AguiPending,
    AguiPendingRequest,
    AguiResume,
    AguiStart,
    AguiStartContext,
    AguiUnrecorded,
    agui_handler,
)
from lugos.core import (
    AbortController,
    AgentEvent,
    ErrorPart,
    HttpRequest,
    HttpResponse,
    Interrupted,
    JsonValue,
    LugosError,
    ModelStreamPart,
    Tool,
    ToolResultReported,
    approval_answer_from_json,
    approval_request_from_json,
    run_state_from_json,
    stream_part_from_json,
)
from lugos.testing import fake_model

from .client import content_type, read_text
from .fixtures import as_list, as_object, as_str
from .runs import agent_over, tool

ORIGIN = "http://lugos.test"


@dataclass(frozen=True, slots=True, kw_only=True)
class Answered:
    """A response as the fixtures record it: status, content type and body text."""

    status: int
    content_type: str | None
    body: str


def _turn(turn: JsonValue) -> list[ModelStreamPart]:
    """Read one scripted turn; an `error` part fails as the generator's `LugosError` did."""
    parts: list[ModelStreamPart] = []
    for part in map(as_object, as_list(turn)):
        if part["type"] == "error":
            error = as_object(part["error"])
            failed = LugosError(as_str(error["code"]), "upstream down")
            parts.append(ErrorPart(error=failed, request_sent=part["requestSent"] is True))
        else:
            parts.append(stream_part_from_json(dict(part)))
    return parts


def _tools(names: JsonValue) -> list[Tool[Never]]:
    made = {
        "publish": tool("publish", {"published": True}, effect="write", needs_approval=True),
        "chart": tool("chart", {"bars": [1, 2]}),
    }
    return [made[as_str(name)] for name in as_list(names)]


def _chart(event: AgentEvent) -> AguiActivity | None:
    """Make an activity for every value result of the `chart` tool."""
    if not isinstance(event, ToolResultReported) or event.result.name != "chart":
        return None
    if event.result.kind != "value":
        return None
    return ActivitySnapshotEvent(
        message_id=f"chart-{event.result.call_id}",
        activity_type="chart",
        content={"result": event.result.output},
        replace=True,
    )


def _request(sent: Mapping[str, JsonValue]) -> HttpRequest:
    headers = {as_str(pair[0]): as_str(pair[1]) for pair in map(as_list, as_list(sent["headers"]))}
    return HttpRequest(
        url=ORIGIN + as_str(sent["path"]),
        method=as_str(sent["method"]),
        headers=headers,
        body=as_str(sent["body"]).encode(),
    )


async def serve_exchange(exchange: Mapping[str, JsonValue]) -> Answered:
    """Serve the exchange's request with the handler its setup describes, and read the answer."""
    setup = as_object(exchange["setup"])
    script = [_turn(turn) for turn in as_list(setup.get("script", []))]
    agent = agent_over(fake_model(script), tools=_tools(setup.get("tools", [])))
    expires_at = setup.get("expiresAt")

    def start(_ctx: AguiStartContext) -> AguiStart | HttpResponse:
        refusal = setup.get("start")
        if refusal == "throws":
            raise RuntimeError("the policy service is down")
        if refusal == 401:

            async def body() -> AsyncIterator[bytes]:
                yield b"Who are you?"

            return HttpResponse(status=401, headers={}, body=body())
        return AguiStart(input="Hello")

    def interrupts(events: Sequence[Interrupted], _ctx: object) -> Mapping[str, str]:
        return {event.request.request_id: as_str(expires_at) for event in events}

    def resume(_ctx: object) -> AguiResume | AguiPending | AguiUnrecorded:
        if "pending" in setup:
            pending = [
                AguiPendingRequest(
                    request=approval_request_from_json(entry["request"]),
                    expires_at=as_str(entry["expiresAt"]),
                )
                for entry in map(as_object, as_list(setup["pending"]))
            ]
            return AguiPending(pending=pending, run_id=as_str(setup["lugosRunId"]))
        resumed = as_object(setup["resume"])
        approvals = as_object(resumed["approvals"])
        return AguiResume(
            resume=run_state_from_json(resumed["resume"]),
            approvals={key: approval_answer_from_json(value) for key, value in approvals.items()},
        )

    hooked = "pending" in setup or "resume" in setup
    handler = agui_handler(
        agent=agent,
        start=start,
        resume=resume if hooked else None,
        interrupts=interrupts if expires_at is not None else None,
        activities=_chart if "chart" in as_list(setup.get("tools", [])) else None,
    )
    response = await handler(_request(as_object(exchange["request"])), AbortController().signal)
    text = await read_text(response)
    return Answered(status=response.status, content_type=content_type(response), body=text)


def answered_json(answered: Answered) -> dict[str, JsonValue]:
    """Return a response as the fixtures record it."""
    return {
        "status": answered.status,
        "contentType": answered.content_type,
        "body": answered.body,
    }
