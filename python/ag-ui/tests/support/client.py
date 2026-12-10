# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""What a client does with a handler: post a body, read the SSE frames, check them.

The reference's `packages/ag-ui/test/support/client.ts`. Its tests also run the official AG-UI
client in process; Python has none, so `client_run` checks each stream the way that client
verifies it (the run opens first and closes last, messages, tool calls and steps are opened before
they are used and closed before the run ends, nothing follows a terminal event), and the official
client reads Python's own streams in the `interop` stage (FR-PRO8, `scripts/interop-protocols.ts`).
"""

import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Mapping
from dataclasses import dataclass
from typing import TypeAlias, TypeVar

from lugos.ag_ui import Serve
from lugos.core import AbortController, AbortSignal, HttpRequest, HttpResponse, JsonValue

Frame: TypeAlias = Mapping[str, JsonValue]
"""One parsed frame: an AG-UI event as the client reads it."""

RUN_URL = "http://lugos.test/agents/assistant/runs"
"""The URL the client posts to; the handler answers it in process."""


def run_body(thread_id: str, run_id: str, text: str = "Hello") -> dict[str, JsonValue]:
    """Return a `RunAgentInput` body with one user message."""
    return {
        "threadId": thread_id,
        "runId": run_id,
        "state": {},
        "messages": [{"id": "user-1", "role": "user", "content": text}],
        "tools": [],
        "context": [],
        "forwardedProps": {},
    }


def run_request(body: JsonValue | str, url: str = RUN_URL) -> HttpRequest:
    """Return a raw POST of `body` (JSON data, or a text sent as is), as a client sends it."""
    text = body if isinstance(body, str) else json.dumps(body)
    headers = {"content-type": "application/json", "accept": "text/event-stream"}
    return HttpRequest(url=url, method="POST", headers=headers, body=text.encode())


def content_type(response: HttpResponse) -> str | None:
    """Return the response's content type, whatever the case of its header name."""
    found = [value for name, value in response.headers.items() if name.lower() == "content-type"]
    return found[0] if found else None


async def read_text(response: HttpResponse) -> str:
    """Read the whole body as UTF-8 text."""
    chunks = [chunk async for chunk in response.body]
    return b"".join(chunks).decode()


def parse_frames(text: str) -> list[Frame]:
    """Split an SSE body into frames.

    Fails unless the body is a sequence of frames, each `data: `, one JSON object with a string
    `type` on one line, then a blank line, and unless no top-level field is written `null`.
    """
    if text == "":
        return []
    if not text.endswith("\n\n"):
        raise AssertionError(f"the body does not end with a blank line: {text[-40:]!r}")
    frames: list[Frame] = []
    for frame in text[:-2].split("\n\n"):
        if not frame.startswith("data: ") or "\n" in frame:
            raise AssertionError(f"not a single-line data frame: {frame!r}")
        event: JsonValue = json.loads(frame[len("data: ") :])
        if not isinstance(event, dict) or not isinstance(event.get("type"), str):
            raise AssertionError(f"not an AG-UI event: {frame!r}")
        nulls = [key for key, value in event.items() if value is None]
        if nulls:
            raise AssertionError(f"fields written null: {nulls} in {frame!r}")
        frames.append(event)
    return frames


def types_of(frames: list[Frame]) -> list[str]:
    """Return the `type` of each frame."""
    return [str(frame["type"]) for frame in frames]


def verify(frames: list[Frame]) -> None:
    """Check a stream's sequence as the official client verifies it; raise on the first fault."""
    open_messages: set[str] = set()
    open_calls: set[str] = set()
    open_steps: set[str] = set()
    opens = {"TEXT": open_messages, "TOOL": open_calls, "STEP": open_steps}
    for index, frame in enumerate(frames):
        kind = frame["type"]
        if index == 0 and kind != "RUN_STARTED":
            raise AssertionError(f"the first event is {kind}, not RUN_STARTED")
        if index > 0 and frames[index - 1]["type"] in ("RUN_FINISHED", "RUN_ERROR"):
            raise AssertionError(f"{kind} follows the terminal event")
        key = str(frame.get("messageId", frame.get("toolCallId", frame.get("stepName"))))
        if kind in ("TEXT_MESSAGE_START", "TOOL_CALL_START", "STEP_STARTED"):
            opened = opens[str(kind)[:4]]
            if key in opened:
                raise AssertionError(f"{kind} for {key}, which is already open")
            opened.add(key)
        elif kind in ("TEXT_MESSAGE_CONTENT", "TOOL_CALL_ARGS") and key not in (
            open_messages | open_calls
        ):
            raise AssertionError(f"{kind} for {key}, which is not open")
        elif kind in ("TEXT_MESSAGE_END", "TOOL_CALL_END", "STEP_FINISHED"):
            opened = opens[str(kind)[:4]]
            if key not in opened:
                raise AssertionError(f"{kind} for {key}, which is not open")
            opened.discard(key)
        elif kind == "RUN_FINISHED" and (open_messages or open_calls or open_steps):
            raise AssertionError("RUN_FINISHED while messages, tool calls or steps are open")
    if frames and frames[-1]["type"] not in ("RUN_FINISHED", "RUN_ERROR"):
        raise AssertionError(f"the stream ends with {frames[-1]['type']}")


@dataclass(frozen=True, slots=True, kw_only=True)
class ClientRun:
    """What a client read of one run: the response, its text, its frames and the run's result."""

    response: HttpResponse
    text: str
    frames: list[Frame]

    @property
    def result(self) -> JsonValue:
        """The `result` of the run's `RUN_FINISHED`, or None."""
        last: Frame = self.frames[-1] if self.frames else {}
        return last.get("result") if last.get("type") == "RUN_FINISHED" else None

    @property
    def last_text(self) -> str:
        """The text of the last text message the client assembled."""
        texts: dict[str, str] = {}
        for frame in self.frames:
            if frame["type"] == "TEXT_MESSAGE_CONTENT":
                key = str(frame["messageId"])
                texts[key] = texts.get(key, "") + str(frame["delta"])
        return list(texts.values())[-1] if texts else ""


async def client_run(
    handler: Serve, body: JsonValue | str, signal: AbortSignal | None = None
) -> ClientRun:
    """Post `body` to `handler`, read the whole body, and check its frames as a client does."""
    response = await handler(run_request(body), signal or AbortController().signal)
    text = await read_text(response)
    frames = parse_frames(text)
    verify(frames)
    return ClientRun(response=response, text=text, frames=frames)


class FrameReader:
    """Reads a response body frame by frame, parsing each one; `cancel()` closes the body."""

    def __init__(self, response: HttpResponse) -> None:
        """Read `response`'s body."""
        self._body: AsyncIterator[bytes] = response.body
        self._pending = ""
        self._buffered: list[Frame] = []

    async def next(self) -> Frame | None:
        """Return the next frame, or None at the end of the body."""
        while not self._buffered:
            chunk = await anext(self._body, None)
            if chunk is None:
                return None
            self._pending += chunk.decode()
            *parts, self._pending = self._pending.split("\n\n")
            self._buffered.extend(frame for part in parts for frame in parse_frames(part + "\n\n"))
        return self._buffered.pop(0)

    async def rest(self) -> list[Frame]:
        """Return every frame left, up to the end of the body."""
        frames: list[Frame] = []
        while (frame := await self.next()) is not None:
            frames.append(frame)
        return frames

    async def cancel(self) -> None:
        """Close the body, as a client that leaves does."""
        close = getattr(self._body, "aclose", None)
        if close is not None:
            await close()


Log: TypeAlias = list[Frame | str]
"""What a test saw, in order: parsed frames, and its own marks such as a hook's call."""


async def read_into(reader: FrameReader, log: Log, until: str | None = None) -> None:
    """Push frames into `log` as they arrive, until the body ends or a frame of type `until`."""
    while (frame := await reader.next()) is not None:
        log.append(frame)
        if frame["type"] == until:
            return


def frames_of(log: Log) -> list[Frame]:
    """Return the frames of a log, without the marks."""
    return [entry for entry in log if not isinstance(entry, str)]


async def settle(turns: int = 5) -> None:
    """Let pending callbacks and tasks run."""
    for _ in range(turns):
        await asyncio.sleep(0)


_T = TypeVar("_T")


async def within(awaitable: Awaitable[_T], what: str, seconds: float = 5) -> _T:
    """Await `awaitable`, failing the test when it does not happen within `seconds`."""
    try:
        return await asyncio.wait_for(awaitable, seconds)
    except TimeoutError:
        raise AssertionError(f"{what} did not happen within {seconds} s") from None
