# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The ASGI application (ADR 0024, section 3): FR-PRO12 and the ASGI part of FR-PRO10.

A hand-written ASGI driver plays the server: it hands the application its scope and the messages
`receive` gives, records every message the application sends, and can make `send` fail.
"""

import asyncio
import json
from collections.abc import AsyncIterator, Callable, Mapping, MutableMapping, Sequence

from lugos.ag_ui import (
    AguiRequestContext,
    AguiResume,
    AguiStart,
    AguiStartContext,
    AsgiApp,
    Serve,
    agui_handler,
    agui_router,
    asgi_app,
)
from lugos.core import (
    AbortController,
    Agent,
    AgentEvent,
    Approvals,
    Approved,
    Budget,
    HttpResponse,
    Interrupted,
    JsonValue,
    RunFinished,
    SaveEnd,
    StopEnd,
    ToolContext,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.client import parse_frames, read_text, run_body, within
from ..support.router import Harness, new_run_body, raw_request, text_turn
from ..support.runs import SavePortDouble, acting, collect, reply, scripted

Message = Mapping[str, object]


class Driver:
    """A server as the application sees it: `receive` and `send`, with what was sent."""

    def __init__(self, incoming: Sequence[Message] = ()) -> None:
        """Queue `incoming` for `receive`."""
        self.queue: asyncio.Queue[Message] = asyncio.Queue()
        for message in incoming:
            self.queue.put_nowait(message)
        self.sent: list[MutableMapping[str, object]] = []
        self.failing = False

    async def receive(self) -> Message:
        """Return the next message, waiting for one."""
        return await self.queue.get()

    async def send(self, message: MutableMapping[str, object]) -> None:
        """Record `message`, or raise once `failing` is set, as a server whose client left."""
        if self.failing:
            raise OSError("the client is gone")
        self.sent.append(message)

    def disconnect(self) -> None:
        """Tell the application the client left."""
        self.queue.put_nowait({"type": "http.disconnect"})

    def body(self) -> bytes:
        """Return the body the application sent, every chunk joined."""
        return b"".join(
            bytes(chunk)
            for message in self.sent
            if message["type"] == "http.response.body"
            and isinstance(chunk := message.get("body", b""), bytes)
        )

    def frames(self) -> list[str]:
        """Return the types of the frames sent."""
        return [str(frame["type"]) for frame in parse_frames(self.body().decode())]


def http_scope(path: str, root_path: str = "", actor: str | None = None) -> dict[str, object]:
    """Return an HTTP scope for a POST to `path`."""
    headers = [(b"content-type", b"application/json"), (b"accept", b"text/event-stream")]
    if actor is not None:
        headers.append((b"x-actor", actor.encode()))
    return {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "root_path": root_path,
        "headers": headers,
        "server": ("lugos.test", 80),
    }


def requests_of(body: JsonValue, parts: int = 1) -> list[Message]:
    """Return the `http.request` messages of `body`, split into `parts`."""
    data = json.dumps(body).encode()
    size = -(-len(data) // parts)
    chunks = [data[index : index + size] for index in range(0, len(data), size)]
    return [
        {"type": "http.request", "body": chunk, "more_body": index < len(chunks) - 1}
        for index, chunk in enumerate(chunks)
    ]


def _start(_ctx: AguiStartContext) -> AguiStart:
    return AguiStart(input="Question")


def _router() -> Harness:
    h = Harness()
    h.next(text_turn("Hello ", "there."))
    return h


class AsgiTest(OfflineAsyncTestCase):
    """Any Serve behind an ASGI server, mounted or not."""

    async def test_driver(self) -> None:
        """FR-PRO12: given a hand-written ASGI driver, a request body in three http.request
        messages, root_path /lugos, a lifespan scope and a websocket scope, when
        asgi_app(agui_router(...)) serves them, then the mounted path gives the same bytes as the
        router served directly, the body is streamed with more_body, lifespan startup and
        shutdown complete, and the websocket is closed
        """
        direct = _router()
        response = await direct.app(
            raw_request("/agents/writer/runs", new_run_body("r1"), "author"),
            AbortController().signal,
        )
        expected = (response.status, await read_text(response))
        for path in ("/lugos/agents/writer/runs", "/agents/writer/runs"):
            driver = Driver(requests_of(new_run_body("r1"), parts=3))
            app: AsgiApp = asgi_app(_router().app)
            await within(
                app(http_scope(path, "/lugos", "author"), driver.receive, driver.send), "the answer"
            )
            self.assertEqual([m["type"] for m in driver.sent[:1]], ["http.response.start"], path)
            start, *bodies = driver.sent
            self.assertEqual((start["status"], driver.body().decode()), expected, path)
            self.assertIn((b"content-type", b"text/event-stream"), _items(start["headers"]))
            self.assertEqual(
                [message["more_body"] for message in bodies],
                [True] * (len(bodies) - 1) + [False],
            )
            self.assertGreater(len(bodies), 2)

        lifespan = Driver([{"type": "lifespan.startup"}, {"type": "lifespan.shutdown"}])
        app = asgi_app(_router().app)
        await within(app({"type": "lifespan"}, lifespan.receive, lifespan.send), "the lifespan")
        self.assertEqual(
            lifespan.sent,
            [{"type": "lifespan.startup.complete"}, {"type": "lifespan.shutdown.complete"}],
        )
        socket = Driver([{"type": "websocket.connect"}])
        await within(app({"type": "websocket", "path": "/"}, socket.receive, socket.send), "close")
        self.assertEqual(socket.sent, [{"type": "websocket.close"}])

    async def test_encoded_paths(self) -> None:
        """FR-PRO12: given agent names a URL percent-encodes (x?y, a%41, and a%2Fb, whose %2F the
        reference's route keeps), and scopes with raw_path, without it, and at root_path /lugos
        with the mount kept in path, stripped from path, or absent from raw_path, when
        asgi_app(agui_router(...)) serves them, then each name is decoded once, as the
        reference's Elysia route decodes it, and start sees the percent-encoded URL
        """
        seen: list[str] = []

        async def served() -> AsyncIterator[bytes]:
            yield b"served"

        def start(ctx: AguiStartContext) -> HttpResponse:
            seen.append(ctx.request.url)
            return HttpResponse(status=200, headers={}, body=served())

        def agent(name: str) -> Agent:
            return define_agent(name=name, model=fake_model([]), budget=Budget(max_steps=1))

        names = {"x?y": "one", "a%41": "two", "a%2Fb": "three", "%zz": "four"}
        router = agui_router(agents={key: agent(name) for key, name in names.items()}, start=start)
        app = asgi_app(router)
        question, percent, slash = "/agents/x%3Fy/runs", "/agents/a%2541/runs", "/agents/a%2Fb/runs"
        cases: list[tuple[str, str | None, str, str]] = [
            ("/agents/x?y/runs", question, "", question),
            ("/agents/x?y/runs", None, "", question),
            ("/agents/a%41/runs", percent, "", percent),
            ("/agents/a%41/runs", None, "", percent),
            ("/agents/a/b/runs", slash, "", slash),
            ("/lugos/agents/x?y/runs", "/lugos" + question, "/lugos", question),
            ("/agents/x?y/runs", "/lugos" + question, "/lugos", question),
            ("/lugos/agents/x?y/runs", question, "/lugos", question),
            ("/lugos/agents/a%41/runs", None, "/lugos", percent),
        ]
        for path, raw, root, url in cases:
            headers = [(b"host", b"lugos.test"), (b"content-type", b"application/json")]
            scope = {**http_scope(path, root), "headers": headers}
            if raw is None:
                del scope["raw_path"]
            else:
                scope["raw_path"] = raw.encode()
            driver = Driver(requests_of(new_run_body("r1")))
            seen.clear()
            await within(app(scope, driver.receive, driver.send), "the answer")
            answer = (driver.sent[0]["status"], driver.body().decode(), seen)
            self.assertEqual(answer, (200, "served", ["http://lugos.test" + url]), (path, raw))
        signal = AbortController().signal
        answers: list[tuple[int, str]] = []
        direct = (
            "/agents/a%252Fb/runs",
            "/agents/a%2fb/runs",
            "/agents/%zz/runs",
            "/agents/%ff/runs",
        )
        for path in direct:
            response = await router(raw_request(path, new_run_body("r1")), signal)
            answers.append((response.status, await read_text(response)))
        unknown = (404, "Unknown agent.")
        self.assertEqual(answers, [(200, "served"), unknown, unknown, unknown])

    async def test_host_is_never_a_path(self) -> None:
        """given agents `public` and `payroll`, when a run for `public` carries a `Host` that is no
        authority, or a target with no leading `/`, as some servers pass on, then the path alone
        picks the agent, and the URL the hook reads takes the server's address instead
        """
        seen: list[str] = []

        def start(ctx: AguiStartContext) -> HttpResponse:
            seen.append(ctx.request.url)
            return HttpResponse(status=200, headers={}, body=served())

        async def served() -> AsyncIterator[bytes]:
            yield b"served"

        def agent(name: str) -> Agent:
            return define_agent(name=name, model=fake_model([]), budget=Budget(max_steps=1))

        app = asgi_app(
            agui_router(agents={name: agent(name) for name in ("public", "payroll")}, start=start)
        )
        public, payroll = "/agents/public/runs", "/agents/payroll/runs"
        address = ("lugos.test", 80)
        socket = ("/run/agents/payroll/runs?", None)
        cases: list[tuple[str, str, tuple[str, int | None] | None, list[str]]] = [
            (f"shop.test{payroll}?", public, address, ["http://lugos.test:80" + public]),
            (f"shop.test{payroll}#", public, address, ["http://lugos.test:80" + public]),
            (f"shop.test\\{payroll}?", public, address, ["http://lugos.test:80" + public]),
            ("[shop.test", public, address, ["http://lugos.test:80" + public]),
            ("[dead]", public, address, ["http://lugos.test:80" + public]),
            ("[:::::]:80", public, address, ["http://lugos.test:80" + public]),
            ("[1.2.3.4]", public, address, ["http://lugos.test:80" + public]),
            ("shop.test, other.test", public, address, ["http://lugos.test:80" + public]),
            ("shop\xe9.test", public, address, ["http://lugos.test:80" + public]),
            ("shop.test:8080", public, address, ["http://shop.test:8080" + public]),
            ("[::1]:8080", public, address, ["http://[::1]:8080" + public]),
            ("", public, ("::1", 80), ["http://[::1]:80" + public]),
            ("", public, socket, ["http://localhost" + public]),
            ("", public, None, ["http://localhost" + public]),
            ("shop.test", f"x{payroll}", address, []),
            ("shop.test", f"http://other.test{payroll}", address, []),
        ]
        for host, path, server, urls in cases:
            headers = [(b"host", host.encode("latin-1")), (b"content-type", b"application/json")]
            scope = {**http_scope(path), "headers": headers, "server": server}
            driver = Driver(requests_of(new_run_body("r1")))
            seen.clear()
            await within(app(scope, driver.receive, driver.send), "the answer")
            status = 200 if urls else 404
            self.assertEqual((driver.sent[0]["status"], seen), (status, urls), (host, path))

    async def test_new_run(self) -> None:
        """FR-PRO10: given a new run whose tool takes time, served by asgi_app, when the client
        disconnects mid-run (http.disconnect, or a send that fails), then the run ends aborted,
        its tool sees its signal, and the application returns
        """
        for how in ("disconnect", "send"):
            self.assertEqual(await self._new_run(how), (how, "aborted", [True]))

    async def _new_run(self, how: str) -> tuple[str, str, list[bool]]:
        seen: list[bool] = []
        started = asyncio.Event()
        release = asyncio.Event()
        ended: asyncio.Future[str] = asyncio.get_running_loop().create_future()

        async def slow(_input: JsonValue, ctx: ToolContext) -> JsonValue:
            started.set()
            await ctx.signal.wait()
            seen.append(ctx.signal.aborted)
            return "late"

        async def quick(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
            await release.wait()
            return "quick"

        def activities(event: AgentEvent) -> None:
            if isinstance(event, RunFinished) and not ended.done():
                ended.set_result(event.stop_reason)

        tools = [
            acting("slow", slow, effect="read", needs_approval=False),
            acting("quick", quick, effect="read", needs_approval=False),
        ]
        agent = scripted(
            [reply([], [("c1", "slow"), ("c2", "quick")]), reply(["Never."])], tools=tools
        ).agent
        serve = agui_handler(agent=agent, start=_start, activities=activities)
        driver = Driver(requests_of(run_body("t1", "r1")))
        served = asyncio.ensure_future(
            asgi_app(serve)(http_scope("/agents/assistant/runs"), driver.receive, driver.send)
        )
        await within(started.wait(), "the tool call")
        if how == "disconnect":
            driver.disconnect()
        else:
            driver.failing = True
        release.set()
        await within(served, "the application's return")
        return how, await within(ended, "the end"), seen

    async def test_resumed_run(self) -> None:
        """FR-PRO10: given a resumed run whose approved tool takes time, served by asgi_app, when
        the client disconnects while the tool runs (http.disconnect, or a send that fails), then
        the run runs to its end, its tool completes once, its final record is saved, and no frame
        is sent after the disconnect
        """
        for how in ("disconnect", "send"):
            ran, last, sent = await self._resumed_run(how)
            self.assertEqual(ran, [False], how)
            self.assertEqual(last, StopEnd(stop_reason="end", output="Published."), how)
            self.assertEqual(sent, ["RUN_STARTED"], how)

    async def _resumed_run(self, how: str) -> tuple[list[bool], object, list[str]]:
        log: list[str] = []
        ran: list[bool] = []
        gate = asyncio.Event()
        started = asyncio.Event()

        async def publish(_input: JsonValue, ctx: ToolContext) -> JsonValue:
            started.set()
            await gate.wait()
            ran.append(ctx.signal.aborted)
            return {"published": True}

        first = scripted(
            [reply([], [("c1", "publish")]), reply(["Published."])],
            tools=[acting("publish", publish)],
        )
        events = await collect(
            first.agent.run("Publish.", durable=SavePortDouble(name="first", log=log))
        )
        interrupt = next(event for event in events if isinstance(event, Interrupted))
        durable = SavePortDouble(name="second", log=log)
        ended = asyncio.Event()

        def resume(_ctx: AguiRequestContext) -> AguiResume:
            approvals: Approvals = {interrupt.request.request_id: Approved()}
            return AguiResume(resume=interrupt.state, approvals=approvals, durable=durable)

        def activities(event: AgentEvent) -> None:
            if isinstance(event, RunFinished):
                ended.set()

        serve: Serve = agui_handler(
            agent=first.agent, start=_start, resume=resume, activities=activities
        )
        entry: JsonValue = {
            "interruptId": interrupt.request.request_id,
            "status": "resolved",
            "payload": {},
        }
        driver = Driver(requests_of({**run_body("t1", "r2"), "resume": [entry]}))
        served = asyncio.ensure_future(
            asgi_app(serve)(http_scope("/agents/assistant/runs"), driver.receive, driver.send)
        )
        await within(started.wait(), "the tool call")
        await within(_until(lambda: len(driver.sent) == 2), "the first frame")
        if how == "disconnect":
            driver.disconnect()
            await within(served, "the application's return")
        else:
            driver.failing = True
        gate.set()
        await within(ended.wait(), "the end of the run")
        await within(served, "the application's return")
        last = durable.saves[-1]
        return ran, last.end if isinstance(last, SaveEnd) else last, driver.frames()

    async def test_shutdown_drains_a_resumed_run(self) -> None:
        """Given a resumed run whose approved tool takes time, served by asgi_app, whose client
        left, when the server sends lifespan shutdown while the tool runs, then shutdown
        completes only after the tool completed once and the run's final record is saved
        """
        log: list[str] = []
        ran: list[bool] = []
        gate = asyncio.Event()
        started = asyncio.Event()

        async def publish(_input: JsonValue, ctx: ToolContext) -> JsonValue:
            started.set()
            await gate.wait()
            ran.append(ctx.signal.aborted)
            return {"published": True}

        first = scripted(
            [reply([], [("c1", "publish")]), reply(["Published."])],
            tools=[acting("publish", publish)],
        )
        events = await collect(
            first.agent.run("Publish.", durable=SavePortDouble(name="first", log=log))
        )
        interrupt = next(event for event in events if isinstance(event, Interrupted))
        durable = SavePortDouble(name="second", log=log)

        def resume(_ctx: AguiRequestContext) -> AguiResume:
            approvals: Approvals = {interrupt.request.request_id: Approved()}
            return AguiResume(resume=interrupt.state, approvals=approvals, durable=durable)

        app = asgi_app(agui_handler(agent=first.agent, start=_start, resume=resume))
        lifespan = Driver([{"type": "lifespan.startup"}])
        living = asyncio.ensure_future(app({"type": "lifespan"}, lifespan.receive, lifespan.send))
        entry: JsonValue = {
            "interruptId": interrupt.request.request_id,
            "status": "resolved",
            "payload": {},
        }
        driver = Driver(requests_of({**run_body("t1", "r2"), "resume": [entry]}))
        served = asyncio.ensure_future(
            app(http_scope("/agents/assistant/runs"), driver.receive, driver.send)
        )
        await within(started.wait(), "the tool call")
        driver.disconnect()
        await within(served, "the application's return")
        lifespan.queue.put_nowait({"type": "lifespan.shutdown"})
        await asyncio.sleep(0.05)
        self.assertEqual(lifespan.sent, [{"type": "lifespan.startup.complete"}])
        self.assertFalse(living.done())
        gate.set()
        await within(living, "the end of the lifespan")
        self.assertEqual(
            lifespan.sent,
            [{"type": "lifespan.startup.complete"}, {"type": "lifespan.shutdown.complete"}],
        )
        self.assertEqual(ran, [False])
        last = durable.saves[-1]
        self.assertEqual(
            last.end if isinstance(last, SaveEnd) else last,
            StopEnd(stop_reason="end", output="Published."),
        )

    async def test_shutdown_waits_only_for_its_own_runs(self) -> None:
        """Given two asgi_app applications in one process, the second serving a resumed run
        whose approved tool takes time, when the first gets lifespan shutdown, then its
        shutdown completes at once, while the second's still waits for its run
        """
        log: list[str] = []
        gate = asyncio.Event()
        started = asyncio.Event()

        async def publish(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
            started.set()
            await gate.wait()
            return {"published": True}

        first = scripted(
            [reply([], [("c1", "publish")]), reply(["Published."])],
            tools=[acting("publish", publish)],
        )
        events = await collect(
            first.agent.run("Publish.", durable=SavePortDouble(name="first", log=log))
        )
        interrupt = next(event for event in events if isinstance(event, Interrupted))

        def resume(_ctx: AguiRequestContext) -> AguiResume:
            approvals: Approvals = {interrupt.request.request_id: Approved()}
            durable = SavePortDouble(name="second", log=log)
            return AguiResume(resume=interrupt.state, approvals=approvals, durable=durable)

        idle = asgi_app(agui_handler(agent=first.agent, start=_start, resume=resume))
        busy = asgi_app(agui_handler(agent=first.agent, start=_start, resume=resume))
        entry: JsonValue = {
            "interruptId": interrupt.request.request_id,
            "status": "resolved",
            "payload": {},
        }
        driver = Driver(requests_of({**run_body("t1", "r2"), "resume": [entry]}))
        served = asyncio.ensure_future(
            busy(http_scope("/agents/assistant/runs"), driver.receive, driver.send)
        )
        await within(started.wait(), "the tool call")
        driver.disconnect()
        await within(served, "the application's return")
        busy_life = Driver([{"type": "lifespan.startup"}, {"type": "lifespan.shutdown"}])
        busy_living = asyncio.ensure_future(
            busy({"type": "lifespan"}, busy_life.receive, busy_life.send)
        )
        idle_life = Driver([{"type": "lifespan.startup"}, {"type": "lifespan.shutdown"}])

        await within(idle({"type": "lifespan"}, idle_life.receive, idle_life.send), "idle shutdown")

        self.assertEqual(
            idle_life.sent,
            [{"type": "lifespan.startup.complete"}, {"type": "lifespan.shutdown.complete"}],
        )
        self.assertFalse(busy_living.done())
        gate.set()
        await within(busy_living, "the end of the busy lifespan")
        self.assertEqual(
            busy_life.sent,
            [{"type": "lifespan.startup.complete"}, {"type": "lifespan.shutdown.complete"}],
        )


def _items(value: object) -> list[object]:
    items: list[object] = [*value] if isinstance(value, (list, tuple)) else []
    return items


async def _until(condition: Callable[[], bool]) -> None:
    while not condition():
        await asyncio.sleep(0)
