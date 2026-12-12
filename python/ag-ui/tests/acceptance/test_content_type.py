# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/ag-ui/test/acceptance/content-type.test.ts
"""A run is posted as `application/json` (ADR 0006, amendment 2026-12-12).

A page on another site cannot start or resume a run with the user's cookies unless a CORS
preflight allows it.
"""

import json
from collections.abc import AsyncIterator

from lugos.ag_ui import AguiRequestContext, AguiStart, AguiStartContext, agui_handler
from lugos.core import (
    AbortController,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    JsonValue,
    TextDeltaPart,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model

NEW_RUN: dict[str, JsonValue] = {"threadId": "thread-1", "runId": "run-1", "messages": []}
RESUME: dict[str, JsonValue] = {
    **NEW_RUN,
    "resume": [{"interruptId": "request-1", "status": "resolved"}],
}


async def post(
    headers: dict[str, str], body: dict[str, JsonValue]
) -> tuple[HttpResponse, str, list[str]]:
    """Post a run; return the response, its text and the hooks the handler called."""
    hooks: list[str] = []

    def start(_ctx: AguiStartContext) -> AguiStart:
        hooks.append("start")
        return AguiStart(input="Hi")

    def resume(_ctx: AguiRequestContext) -> HttpResponse:
        hooks.append("resume")
        return HttpResponse(status=204, headers={}, body=nothing())

    finish = FinishPart(finish_reason=FinishReason(unified="stop"))
    agent = define_agent(
        name="assistant",
        model=fake_model([[TextDeltaPart(delta="ok"), finish]]),
        budget=Budget(max_steps=1),
    )
    serve = agui_handler(agent=agent, start=start, resume=resume)
    request = HttpRequest(
        url="http://localhost/runs", method="POST", headers=headers, body=json.dumps(body).encode()
    )
    response = await serve(request, AbortController().signal)
    text = b"".join([chunk async for chunk in response.body]).decode()
    return response, text, hooks


async def nothing() -> AsyncIterator[bytes]:
    """Yield no chunk."""
    for chunk in ():
        yield chunk


class ContentTypeTest(OfflineAsyncTestCase):
    """The content type of a run."""

    async def test_refused(self) -> None:
        """given a new run or a resume posted with no content type, a type a browser sends without
        a preflight, a longer or suffixed type or a list of types, when the handler receives it,
        then 415 with a fixed text, the body unread and no hook called
        """
        types = [
            None,
            "",
            "text/plain",
            "text/plain;charset=UTF-8",
            "text/plain; application/json",
            "application/x-www-form-urlencoded",
            "multipart/form-data; boundary=x",
            "application/jsonp",
            "application/ld+json",
            "text/plain, application/json",
            "application/json, text/plain",
        ]
        for value in types:
            for body in (NEW_RUN, RESUME):
                with self.subTest(type=value, resume="resume" in body):
                    headers = {} if value is None else {"content-type": value}
                    response, text, hooks = await post(headers, body)
                    self.assertEqual(response.status, 415)
                    self.assertEqual(response.headers["content-type"], "text/plain; charset=utf-8")
                    self.assertEqual(text, "The content type must be application/json.")
                    self.assertEqual(hooks, [])

    async def test_accepted(self) -> None:
        """given application/json in any case, with or without parameters, when the handler
        receives it, then the run starts
        """
        for headers in (
            {"content-type": "application/json"},
            {"content-type": "application/json; charset=utf-8"},
            {"Content-Type": "Application/JSON ;charset=utf-8"},
        ):
            with self.subTest(headers=headers):
                response, text, hooks = await post(headers, NEW_RUN)
                self.assertEqual(response.status, 200)
                self.assertIn("RUN_FINISHED", text)
                self.assertEqual(hooks, ["start"])
