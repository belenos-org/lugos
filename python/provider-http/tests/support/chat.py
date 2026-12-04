# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""In-memory chat endpoints for the ported usage tests: the reference's `fetch` functions."""

import json
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, field

from lugos.core import (
    AbortSignal,
    HttpRequest,
    HttpResponse,
    JsonValue,
    ModelRequest,
    TextPart,
    UserMessage,
)

from .cassettes import body_of

INFERENCE_URL = "https://inference.example.com/v1"


@dataclass(frozen=True, slots=True, kw_only=True)
class Answer:
    """One response: a status, a body text (or chunks of bytes) and headers."""

    body: str | Sequence[bytes] = ""
    status: int = 200
    headers: Mapping[str, str] = field(
        default_factory=lambda: {"content-type": "text/event-stream"}
    )

    def response(self) -> HttpResponse:
        """Return it as an `HttpResponse` whose body streams the chunks."""
        chunks = [self.body.encode()] if isinstance(self.body, str) else list(self.body)
        return HttpResponse(status=self.status, headers=self.headers, body=body_of(*chunks))


def failure(status: int, body: JsonValue, headers: Mapping[str, str] | None = None) -> Answer:
    """Return a failed response: `body` as JSON, or as it is when it is a string."""
    text = body if isinstance(body, str) else json.dumps(body)
    return Answer(body=text, status=status, headers=headers or {})


def event(value: JsonValue) -> str:
    """Return one server-sent event holding `value` as JSON."""
    return f"data: {json.dumps(value, ensure_ascii=False)}\n\n"


def choice(delta: JsonValue, finish_reason: str | None = None) -> dict[str, JsonValue]:
    """Return a chunk with one choice at index 0."""
    return {"choices": [{"index": 0, "delta": delta, "finish_reason": finish_reason}]}


DONE = "data: [DONE]\n\n"


class Endpoint:
    """An `HttpTransport` answering with `answer(request)`, recording each request."""

    def __init__(self, answer: Callable[[HttpRequest], Answer | Awaitable[Answer]]) -> None:
        """Keep the answering function."""
        self.answer = answer
        self.requests: list[HttpRequest] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Record the request, then answer it."""
        self.requests.append(request)
        answer = self.answer(request)
        return (answer if isinstance(answer, Answer) else await answer).response()

    def bodies(self) -> list[JsonValue]:
        """Return the JSON bodies received, in order."""
        return [json.loads(request.body) for request in self.requests]


def scripted(*answers: Answer) -> Endpoint:
    """Return an endpoint giving each answer in turn, then the last one again."""
    count: list[None] = []

    def answer(_request: HttpRequest) -> Answer:
        count.append(None)
        return answers[min(len(count), len(answers)) - 1]

    return Endpoint(answer)


def question(text: str) -> ModelRequest:
    """Return a request holding one user text."""
    return ModelRequest(messages=(UserMessage(content=(TextPart(text=text),)),))
