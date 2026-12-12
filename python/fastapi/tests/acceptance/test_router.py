# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/elysia/test/acceptance/router.test.ts
"""The router of `lugos-ag-ui` judged against the FastAPI router (ADR 0029, section 6).

The two entries of the reference that compare `aguiRouter` with the plugin: here `agui_router`
with `lugos_router` in a FastAPI application, each over its own desk and scripted agents. The file's
other entries need no plugin and are ported in `python/ag-ui/tests`. `test_divergence.py`
reads the record of it.
"""

import ast
import importlib.util
import json
import sys
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Never, TypedDict

from fastapi import FastAPI
from lugos.ag_ui import AguiApprovals, AguiAssignContext, AguiStart, AguiStartContext, agui_router
from lugos.core import (
    AbortController,
    Agent,
    ApprovalAnswer,
    ApprovalRecord,
    Budget,
    HttpRequest,
    HttpResponse,
    Interrupted,
    JsonValue,
    Tool,
    define_agent,
)
from lugos.fastapi import lugos_router
from lugos.hitl import RecordOptions, create_approvals, memory_approval_store
from lugos.testing import (
    OfflineAsyncTestCase,
    OfflineTestCase,
    fake_model,
    fixed_clock,
    sequential_ids,
)

from ..support.agents import call_turn, run_body, text_turn
from ..support.client import request

DAY = 86_400_000
RUNS = "/agents/writer/runs"


@dataclass(frozen=True, slots=True)
class Answer:
    """One answer, as the two servers are compared."""

    status: object
    type: str | None
    text: str


Send = Callable[[str, str, str, str | None], Awaitable[Answer]]
"""Sends a method, a path and a body as an actor."""


class Options(TypedDict):
    """What both routers take."""

    agents: dict[str, Agent]
    start: Callable[[AguiStartContext], AguiStart]
    approvals: AguiApprovals


async def nothing() -> AsyncIterator[bytes]:
    """Yield an empty body."""
    for chunk in ():
        yield chunk


def options(ran: list[JsonValue]) -> Options:
    """Return a fresh application: `writer`, whose `publish` the editor approves."""

    def execute(value: JsonValue, _ctx: object) -> JsonValue:
        ran.append(value)
        return "publish done"

    publish: Tool[JsonValue] = Tool(
        name="publish",
        description="Runs publish.",
        input_schema={"type": "object"},
        effect="write",
        needs_approval=True,
        execute=execute,
    )
    tools: list[Tool[Never]] = [publish]

    def actor(request: HttpRequest) -> str | HttpResponse:
        name = request.headers.get("x-actor")
        return name if name is not None else HttpResponse(status=401, headers={}, body=nothing())

    def can_answer(who: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> bool:
        return who == "editor"

    def assign(_events: Sequence[Interrupted], _ctx: AguiAssignContext) -> RecordOptions:
        return RecordOptions(assignees=["editor"], ttl_ms=DAY)

    return {
        "agents": {
            "writer": define_agent(
                name="writer",
                model=fake_model([call_turn("publish"), text_turn("Done.")]),
                tools=tools,
                budget=Budget(max_steps=4),
                clock=fixed_clock(0),
                ids=sequential_ids("writer-"),
            )
        },
        "start": lambda _ctx: AguiStart(input="Publish it."),
        "approvals": AguiApprovals(
            desk=create_approvals(store=memory_approval_store(), clock=fixed_clock(0)),
            actor=actor,
            can_answer=can_answer,
            assign=assign,
        ),
    }


def headers_of(actor: str | None) -> dict[str, str]:
    """Return the headers of a JSON request, sent as `actor` when given."""
    return {"content-type": "application/json"} | ({} if actor is None else {"x-actor": actor})


def plugin(ran: list[JsonValue]) -> Send:
    """Serve through a FastAPI application."""
    app = FastAPI()
    app.include_router(lugos_router(**options(ran)))

    async def send(method: str, path: str, body: str, actor: str | None) -> Answer:
        got = await request(app, path, body, method=method, headers=headers_of(actor))
        return Answer(got.status, got.content_type, got.text)

    return send


def router(ran: list[JsonValue]) -> Send:
    """Serve through `agui_router` alone."""
    serve = agui_router(**options(ran))

    async def send(method: str, path: str, body: str, actor: str | None) -> Answer:
        url = f"http://lugos.test{path}"
        sent = HttpRequest(url=url, method=method, headers=headers_of(actor), body=body.encode())
        response = await serve(sent, AbortController().signal)
        text = b"".join([chunk async for chunk in response.body]).decode()
        return Answer(response.status, response.headers.get("content-type"), text)

    return send


async def exchange(send: Send) -> list[Answer]:
    """Live an approval's whole life, refusals included; return the answers in order."""

    def entry(id_: str, answer: str = "approved") -> str:
        resumed = {"interruptId": id_, "status": "resolved", "payload": {"answer": answer}}
        return json.dumps({"threadId": "t1", "runId": "r2", "messages": [], "resume": [resumed]})

    answers = [
        await send("POST", "/agents/ghost/runs", run_body("r0"), "author"),
        await send("POST", RUNS, '{"messages": "not AG-UI"}', "author"),
        await send("POST", RUNS, run_body("r1"), "author"),
        await send("GET", "/approvals", "", None),
        queue := await send("GET", "/approvals", "", "editor"),
    ]
    if queue.status != 200:
        raise AssertionError(f"the queue answered {queue}")
    [pending] = json.loads(queue.text)
    asked = str(pending["requestId"])
    answers += [
        await send("POST", RUNS, entry(asked), None),
        await send("POST", RUNS, entry("unknown"), "editor"),
        await send("POST", RUNS, entry(asked, "maybe"), "editor"),
        await send("POST", RUNS, entry(asked), "author"),
        await send("POST", RUNS, entry(asked), "editor"),
        await send("POST", RUNS, entry(asked), "editor"),
    ]
    return answers


class RouterAndPluginTest(OfflineAsyncTestCase):
    """`agui_router` and the FastAPI router answer alike."""

    async def test_same_answers(self) -> None:
        """given the same runs, resumes, refusals and queue reads sent to the Elysia plugin and to
        the router, when each answers, then the statuses, content types and bodies are equal and
        the approved tool runs once
        """
        expected_ran: list[JsonValue] = []
        expected = await exchange(plugin(expected_ran))
        ran: list[JsonValue] = []
        answers = await exchange(router(ran))
        self.assertEqual(answers, expected)
        self.assertEqual(
            [answer.status for answer in answers],
            [404, 400, 200, 401, 200, 401, 404, 400, 403, 200, 409],
        )
        self.assertEqual(ran, expected_ran)
        self.assertEqual(len(ran), 1)


def imported(module: str) -> list[str]:
    """Return the absolute names the source of `module` imports, at any depth of the file."""
    spec = importlib.util.find_spec(module)
    assert spec is not None and spec.origin is not None, module
    package = module if spec.submodule_search_locations is not None else module.rpartition(".")[0]
    names: list[str] = []
    for node in ast.walk(ast.parse(Path(spec.origin).read_text("utf-8"))):
        if isinstance(node, ast.Import):
            names += [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom):
            dots = "." * node.level
            names.append(importlib.util.resolve_name(dots + (node.module or ""), package))
    return names


class EntryPointTest(OfflineTestCase):
    """The router needs no web framework."""

    def test_no_framework(self) -> None:
        """given the router entry point, when its modules are followed through their imports, then
        none imports elysia
        """
        seen: set[str] = set()
        packages: set[str] = set()
        left = ["lugos.ag_ui"]
        while left:
            module = left.pop()
            if module in seen:
                continue
            seen.add(module)
            for name in imported(module):
                if name.startswith("lugos.ag_ui"):
                    left.append(name)
                elif name.split(".")[0] not in sys.stdlib_module_names:
                    packages.add(name)
        self.assertGreater(len(seen), 2)
        self.assertEqual(packages, {"lugos.core", "lugos.hitl"})
