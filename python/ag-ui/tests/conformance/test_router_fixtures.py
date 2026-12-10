# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The router exchanges of `conformance/fixtures/ag-ui/router.json` (ADR 0024, section 7).

The reference's generator (`scripts/conformance/wave4/ag-ui.ts`, `routerFile`) served its Elysia
plugin as `packages/elysia/test/acceptance/refusals.test.ts` does: the agents `writer` and `rival`
(tools `publish` and `archive`, which need approval, and `ask`), a memory desk at 2200-01-01, the
`x-actor` header as the actor, `can_answer` allowing the editor unless an exchange names another
policy, every request assigned to the editor for a day, and `start` giving each run the next
scripted model. Python builds the same router and sends the same requests, in order.
"""

import json
from collections.abc import Mapping, Sequence

from lugos.ag_ui import (
    AguiApprovals,
    AguiAssignContext,
    AguiStart,
    AguiStartContext,
    agui_router,
)
from lugos.core import (
    AbortController,
    Agent,
    ApprovalAnswer,
    ApprovalRecord,
    Budget,
    HttpRequest,
    Interrupted,
    JsonValue,
    ModelPort,
    define_agent,
    stream_part_from_json,
)
from lugos.hitl import RecordOptions, ask_tool, create_approvals, memory_approval_store
from lugos.testing import OfflineAsyncTestCase, canonical, fake_model, fixed_clock, sequential_ids

from ..support.client import content_type, parse_frames, read_text
from ..support.fixtures import FIXTURES, as_list, as_object, as_str, read_json
from ..support.router import (
    DAY,
    FUTURE,
    ORIGIN,
    Ctx,
    Log,
    MovableClock,
    approval_tool,
    header_actor,
)

ROUTER = FIXTURES / "router.json"


def request_of(sent: Mapping[str, JsonValue]) -> HttpRequest:
    """Return the request an exchange recorded."""
    headers = {as_str(pair[0]): as_str(pair[1]) for pair in map(as_list, as_list(sent["headers"]))}
    return HttpRequest(
        url=ORIGIN + as_str(sent["path"]),
        method=as_str(sent["method"]),
        headers=headers,
        body=as_str(sent["body"]).encode(),
    )


def comparable(type_: str | None, body: str) -> JsonValue:
    """Return a body as it is compared: frames and JSON as canonical JSON, text as is."""
    if type_ == "text/event-stream":
        frames: list[JsonValue] = [canonical(dict(frame)) for frame in parse_frames(body)]
        return frames
    if type_ is not None and type_.startswith("application/json"):
        return canonical(json.loads(body))
    return body


class RouterFixturesTest(OfflineAsyncTestCase):
    """The router answers the reference's requests with the reference's answers."""

    async def test_exchanges(self) -> None:
        """FR-PRO11: given the router exchanges generated from the reference's Elysia plugin (a
        run, interrupts, the approvals queue, refusals 400, 403, 404 and 409, an elicitation
        answered by another actor, can_answer returning 1, an accepted resume and an unknown
        agent), when the Python router answers the same requests in order, then each status,
        content type and body equals the reference's, frames and JSON compared as canonical JSON
        """
        fixture = read_json(ROUTER)
        queue: list[ModelPort] = []
        policy = {"returns_one": False}
        log = Log()

        def agent(name: str) -> Agent:
            return define_agent(
                name=name,
                model=fake_model([]),
                tools=[approval_tool("publish", log), approval_tool("archive", log), ask_tool()],
                budget=Budget(max_steps=6),
                clock=fixed_clock(0),
                ids=sequential_ids(f"{name}-"),
            )

        def can_answer(actor: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> object:
            return 1 if policy["returns_one"] else actor == "editor"

        def assign(_events: Sequence[Interrupted], _ctx: AguiAssignContext) -> RecordOptions:
            return RecordOptions(assignees=["editor"], ttl_ms=DAY)

        def start(ctx: AguiStartContext) -> AguiStart:
            model = queue.pop(0) if queue else None
            marker = "resumed" if ctx.resuming else "run"
            return AguiStart(input="Publish.", context=Ctx(marker), model=model)

        desk = create_approvals(store=memory_approval_store(), clock=MovableClock(FUTURE))
        router = agui_router(
            agents={"writer": agent("writer"), "rival": agent("rival")},
            start=start,
            approvals=AguiApprovals(
                desk=desk, actor=header_actor, can_answer=can_answer, assign=assign
            ),
        )
        for exchange in map(as_object, as_list(fixture["exchanges"])):
            name = as_str(exchange["name"])
            if "script" in exchange:
                script = [
                    [stream_part_from_json(part) for part in as_list(turn)]
                    for turn in as_list(exchange["script"])
                ]
                queue.append(fake_model(script))
            policy["returns_one"] = exchange.get("policy") == "canAnswer returns 1"
            response = await router(
                request_of(as_object(exchange["request"])), AbortController().signal
            )
            text = await read_text(response)
            expected = as_object(exchange["response"])
            want_type = expected["contentType"]
            got_type = content_type(response)
            with self.subTest(name):
                self.assertEqual(
                    (response.status, got_type, comparable(got_type, text)),
                    (
                        expected["status"],
                        want_type,
                        comparable(
                            want_type if isinstance(want_type, str) else None,
                            as_str(expected["body"]),
                        ),
                    ),
                )
