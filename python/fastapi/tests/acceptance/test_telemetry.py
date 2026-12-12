# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""What FastAPI records by itself (ADR 0029, section 3): FR-PLG5."""

import contextlib
from collections.abc import Generator
from types import SimpleNamespace

from fastapi import FastAPI
from lugos.ag_ui import AguiStart, AguiStartContext
from lugos.fastapi import lugos_router
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.agents import Served, run_body, text_turn
from ..support.client import request

PLANTED = "the-planted-text"
RUNS = "/agents/writer/runs"


class Recorder:
    """A tracer provider, its tracer and spans, a logger provider and its logger, in one.

    Every argument any of them is given is recorded as text. The OpenTelemetry SDK is not
    installed: this has the methods FastAPI calls, not the API's types.
    """

    def __init__(self) -> None:
        """Record nothing yet."""
        self.seen: list[str] = []

    def _note(self, *values: object, **named: object) -> None:
        self.seen.append(f"{values!r} {named!r}")

    def get_tracer(self, *_args: object, **_named: object) -> "Recorder":
        """Return the tracer."""
        return self

    def get_logger(self, *_args: object, **_named: object) -> "Recorder":
        """Return the logger."""
        return self

    def start_span(self, *args: object, **named: object) -> "Recorder":
        """Record and return a span."""
        self._note(*args, **named)
        return self

    @contextlib.contextmanager
    def start_as_current_span(self, *args: object, **named: object) -> "Generator[Recorder]":
        """Record an operation's span."""
        self._note(*args, **named)
        yield self

    def emit(self, *args: object, **named: object) -> None:
        """Record a log record."""
        self._note(*args, **named)

    set_attribute = set_attributes = set_status = update_name = record_exception = emit

    def end(self, *_args: object) -> None:
        """End a span."""


def recorded() -> tuple[Recorder, FastAPI]:
    """Return an application whose telemetry goes to a recorder."""
    recorder = Recorder()
    # A namespace's attributes are untyped: the recorder is none of the API's classes.
    providers = SimpleNamespace(recorder=recorder)
    app = FastAPI(
        telemetry={"tracer_provider": providers.recorder, "logger_provider": providers.recorder}
    )
    return recorder, app


class TelemetryTest(OfflineAsyncTestCase):
    """FastAPI's spans and logs hold no message content of a lugos route."""

    async def test_no_content(self) -> None:
        """FR-PLG5: given an application with a tracer and a logger provider, when a run whose
        message holds a planted text, a malformed body that holds it and a run whose hook raises
        with it are sent, then spans are recorded and none of them, nor any log record, holds the
        planted text
        """
        served = Served()
        served.models = [fake_model([text_turn(PLANTED)])]
        recorder, app = recorded()
        app.include_router(served.router())

        def fails(_ctx: AguiStartContext) -> AguiStart:
            raise ValueError(PLANTED)

        app.include_router(
            lugos_router(agents={"writer": served.agent()}, start=fails), prefix="/failing"
        )
        run = await request(app, RUNS, run_body("r1", PLANTED))
        self.assertEqual(run.status, 200, run.text)
        self.assertEqual(run.types[-1], "RUN_FINISHED")
        self.assertIn(PLANTED, run.text)
        malformed = await request(app, RUNS, '{"threadId": "' + PLANTED)
        self.assertEqual(malformed.status, 400)
        failing = await request(app, "/failing" + RUNS, run_body("r2", PLANTED))
        self.assertEqual(failing.status, 500)
        self.assertGreaterEqual(len(recorder.seen), 3)
        self.assertEqual([note for note in recorder.seen if PLANTED in note], [])

    async def test_recorder_sees_content(self) -> None:
        """given the same providers, when a route of the application itself raises with the
        planted text, then the recorder holds it: the check above can fail
        """
        recorder, app = recorded()

        async def fails() -> None:
            raise ValueError(PLANTED)

        app.add_api_route("/fails", fails)
        with self.assertRaises(ValueError):
            await request(app, "/fails", method="GET")
        self.assertTrue(any(PLANTED in note for note in recorder.seen), recorder.seen)

    async def test_no_provider(self) -> None:
        """FR-PLG5: given no provider, when a run is served, then no connection is opened (the
        suite refuses and reports every one)
        """
        served = Served()
        served.models = [fake_model([text_turn("Hello.")])]
        app = FastAPI()
        app.include_router(served.router())
        self.assertEqual((await request(app, RUNS, run_body("r1"))).status, 200)
