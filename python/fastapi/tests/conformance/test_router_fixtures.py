# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The exchanges of `conformance/fixtures/ag-ui/router.json`, through a FastAPI application.

The reference's generator served its Elysia plugin: the agents `writer` and `rival` (tools
`publish` and `archive`, which need approval, and `ask`), a memory desk at 2200-01-01, the
`x-actor` header as the actor, the editor as the only one who may answer unless an exchange names
another policy, every request assigned to the editor for a day, and `start` giving each run the
next scripted model. Python sends the same requests, in order, under a prefix.
"""

import json
from collections.abc import Sequence
from typing import Never

from fastapi import FastAPI
from lugos.ag_ui import AguiApprovals, AguiAssignContext, AguiStart, AguiStartContext
from lugos.core import (
    Agent,
    ApprovalAnswer,
    ApprovalRecord,
    Budget,
    HttpRequest,
    Interrupted,
    JsonValue,
    ModelPort,
    Tool,
    define_agent,
    stream_part_from_json,
)
from lugos.fastapi import lugos_router
from lugos.hitl import RecordOptions, ask_tool, create_approvals, memory_approval_store
from lugos.testing import (
    OfflineAsyncTestCase,
    canonical,
    fake_model,
    fixed_clock,
    sequential_ids,
)

from ..support.client import Exchange, request
from ..support.fixtures import ROUTER, as_list, as_object, as_str, read_json

FUTURE = 7_258_118_400_000
"""2200-01-01T00:00:00Z: the time the reference recorded at."""
DAY = 86_400_000


def approval_tool(name: str) -> Tool[Never]:
    """Return the reference's tool `name`, which needs approval."""
    made: Tool[JsonValue] = Tool(
        name=name,
        description=f"Runs {name}.",
        input_schema={"type": "object"},
        effect="write",
        needs_approval=True,
        execute=lambda _value, _ctx: f"{name} done",
    )
    return made


def agent(name: str) -> Agent:
    """Return the reference's agent `name`."""
    return define_agent(
        name=name,
        model=fake_model([]),
        tools=[approval_tool("publish"), approval_tool("archive"), ask_tool()],
        budget=Budget(max_steps=6),
        clock=fixed_clock(0),
        ids=sequential_ids(f"{name}-"),
    )


def comparable(type_: JsonValue, body: str) -> JsonValue:
    """Return a body as it is compared: frames and JSON as canonical JSON, text as is."""
    if type_ == "text/event-stream":
        assert body.endswith("\n\n"), body[-40:]
        return [canonical(json.loads(frame[6:])) for frame in body[:-2].split("\n\n")]
    if isinstance(type_, str) and type_.startswith("application/json"):
        return canonical(json.loads(body))
    return body


def actor(request: HttpRequest) -> str:
    """Return the actor the exchange names."""
    return request.headers["x-actor"]


class RouterFixturesTest(OfflineAsyncTestCase):
    """The FastAPI router answers the reference's requests with the reference's answers."""

    async def test_exchanges(self) -> None:
        """FR-PLG3: given the router exchanges recorded from the reference's Elysia plugin, when
        they are replayed in order through a FastAPI application that includes the router under a
        prefix, then each status, content type and body equals the recorded one, frames and JSON
        compared as canonical JSON
        """
        queue: list[ModelPort] = []
        policy = {"returns_one": False}

        def can_answer(who: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> object:
            return 1 if policy["returns_one"] else who == "editor"

        def assign(_events: Sequence[Interrupted], _ctx: AguiAssignContext) -> RecordOptions:
            return RecordOptions(assignees=["editor"], ttl_ms=DAY)

        def start(_ctx: AguiStartContext) -> AguiStart:
            return AguiStart(input="Publish.", model=queue.pop(0) if queue else None)

        desk = create_approvals(store=memory_approval_store(), clock=fixed_clock(FUTURE))
        app = FastAPI()
        app.include_router(
            lugos_router(
                agents={"writer": agent("writer"), "rival": agent("rival")},
                start=start,
                approvals=AguiApprovals(
                    desk=desk, actor=actor, can_answer=can_answer, assign=assign
                ),
            ),
            prefix="/lugos",
        )
        exchanges = [as_object(each) for each in as_list(read_json(ROUTER)["exchanges"])]
        self.assertEqual(len(exchanges), 15)
        for exchange in exchanges:
            if "script" in exchange:
                turns = [as_list(turn) for turn in as_list(exchange["script"])]
                queue.append(
                    fake_model([[stream_part_from_json(part) for part in turn] for turn in turns])
                )
            policy["returns_one"] = exchange.get("policy") == "canAnswer returns 1"
            sent = as_object(exchange["request"])
            pairs = [as_list(pair) for pair in as_list(sent["headers"])]
            got: Exchange = await request(
                app,
                "/lugos" + as_str(sent["path"]),
                as_str(sent["body"]),
                method=as_str(sent["method"]),
                headers={as_str(name): as_str(value) for name, value in pairs},
            )
            expected = as_object(exchange["response"])
            type_ = expected["contentType"]
            with self.subTest(as_str(exchange["name"])):
                self.assertEqual(
                    (got.status, got.content_type), (expected["status"], type_), got.text
                )
                self.assertEqual(
                    comparable(type_, got.text), comparable(type_, as_str(expected["body"]))
                )
