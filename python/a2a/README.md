# lugos-a2a (Python)

> **Status: pre-alpha, not on PyPI yet: this package installs from the repository.** Milestone M19, wave 4. The Python implementation of [`@lugos/a2a`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/a2a/README.md): `connect_a2a` reads a remote A2A 1.0 agent's card once and returns the agent as one lugos tool, over JSON-RPC; a remote task that needs input becomes an interrupt that a resume answers.

**Usage tests:** [python/a2a/tests/usage/](https://github.com/belenos-org/lugos/tree/main/python/a2a/tests/usage), one complete offline program per task (connect, delegate, handle a failed task, answer a question, approve, stop, credentials, origins).

## Purpose

Uses a remote A2A 1.0 agent from a lugos agent over JSON-RPC ([ADR 0011](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0011-open-responses-and-a2a.md), [ADR 0024](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0024-python-protocol-ports.md)): the remote agent becomes one lugos tool, a completed remote task or a direct reply becomes the tool's value, and a remote task in `INPUT_REQUIRED` becomes an interrupt answered by a resume. The package has no A2A SDK: it writes the JSON-RPC wire itself, as the reference's SDK client writes it.

- **Explicit connection.** The caller passes the agent's URL and the `HttpTransport` that reaches it: there is no default agent, no default transport and no environment read. Credentials go in a `headers` callback, read at each request.
- **Read once.** `connect_a2a` reads the agent card once and returns the tool; a run never reads the card. A card that cannot be read or is not usable raises `LugosError` with the code `a2a_unavailable`.
- **One tool, one blocking message.** Each tool call sends one blocking `SendMessage` and gives the model the reply as a value. Failures are `tool_failed` values, never exceptions.
- **Questions are interrupts.** A remote task in `INPUT_REQUIRED` interrupts the run with a one-field form; the resume sends the human's reply to the same task. Nothing is kept in memory across the interrupt, so the resume can happen in another process.

## Install

Not on PyPI yet: install it from the repository, with `lugos-core` from the same repository, so that every lugos package comes from the same code:

```sh
pip install lugos-a2a@git+https://github.com/belenos-org/lugos#subdirectory=python/a2a \
  lugos-core@git+https://github.com/belenos-org/lugos#subdirectory=python/core
```

It needs Python 3.11 or later and depends on `lugos-core` only. It starts no timer and makes no network call but through the caller's transport.

## Example

The remote agent here is a short hand-written transport: it answers the card at `/.well-known/agent-card.json`, then one `SendMessage` with a completed task. An application passes its own transport (such as `lugos.provider_http`'s `stdlib_transport()`) and the agent's real URL.

```python runnable
import asyncio
import json
from collections.abc import AsyncIterator

from lugos.a2a import connect_a2a
from lugos.core import (
    AbortSignal,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    TextDeltaPart,
    ToolCall,
    ToolResultReported,
    define_agent,
)
from lugos.testing import fake_model

CARD = {
    "name": "Weather Agent",  # free text: the tool needs a name of its own
    "description": "Answers questions about the weather.",
    "supportedInterfaces": [
        {"url": "http://weather.test/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0"}
    ],
    "skills": [
        {"id": "forecast", "name": "Forecast", "description": "Gives the forecast for a city."}
    ],
}


async def chunks(value: object) -> AsyncIterator[bytes]:
    yield json.dumps(value).encode()


class WeatherAgent:
    """A remote agent written by hand: its card, then one reply to SendMessage."""

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        headers = {"content-type": "application/json"}
        if request.method == "GET":  # /.well-known/agent-card.json
            return HttpResponse(status=200, headers=headers, body=chunks(CARD))
        task = {
            "id": "task-1",
            "contextId": "context-1",
            "status": {"state": "TASK_STATE_COMPLETED"},
            "artifacts": [{"artifactId": "forecast", "parts": [{"text": "Sunny in Lyon."}]}],
        }
        reply = {"jsonrpc": "2.0", "id": json.loads(request.body)["id"], "result": {"task": task}}
        return HttpResponse(status=200, headers=headers, body=chunks(reply))


async def main() -> None:
    connection = await connect_a2a(
        url="http://weather.test",
        transport=WeatherAgent(),
        headers=lambda: {"authorization": "Bearer example-token"},  # read at each request
        name="weather",
    )
    print(connection.card.endpoint.url)  # http://weather.test/a2a
    print(connection.tool.description)

    agent = define_agent(
        name="assistant",
        model=fake_model(
            [
                [
                    ToolCall(call_id="c1", name="weather", input='{"message":"Weather in Lyon?"}'),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ],
                [
                    TextDeltaPart(delta="It is sunny in Lyon."),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ],
            ]
        ),
        tools=[connection.tool],
        budget=Budget(max_steps=2),
    )
    run = agent.run("What is the weather in Lyon?")
    async for event in run:
        if isinstance(event, ToolResultReported):
            print(
                event.result.output
            )  # {'text': 'Sunny in Lyon.', 'taskId': ..., 'contextId': ...}
    result = await run.result
    print(result.stop_reason, result.output)  # end It is sunny in Lyon.


asyncio.run(main())
```

## API surface

Everything public is listed in `lugos.a2a.__all__`; the snapshot is [python/api/a2a.pyi](https://github.com/belenos-org/lugos/blob/main/python/api/a2a.pyi).

- `connect_a2a(*, url, transport, headers=None, name=None, origins=(), effect="external", needs_approval=None, max_rounds=10, signal=None)` reads the card once and returns an `A2aConnection`. It raises `LugosError` with the code `a2a_unavailable` when the card cannot be read or is not usable, and `LugosConfigError` for invalid options, an invalid tool name, a reserved header or an endpoint on an origin not allowed.
  - `url`: the agent's base URL; the card is read at `<url>/.well-known/agent-card.json`, whatever the path's last segment.
  - `transport`: the caller's `HttpTransport`, the only way out to the network.
  - `headers`: `() -> Mapping[str, str]`, read at each request, the card's included (credentials). `A2A-Version` and `Content-Type`, in any case, are refused: lugos sets them.
  - `name`: the tool's name, else the card's; it must match `^[a-zA-Z0-9_-]{1,64}$`, and lugos never rewrites one.
  - `origins`: other origins (`scheme://host:port`, no path) the card's endpoint may be on.
  - `effect`, `needs_approval`: the tool's; lugos sets no approval policy.
  - `max_rounds`: how many times one tool call may ask for input, a positive integer.
  - `signal`: ends the card's request; once it fires, `connect_a2a` raises its reason, unwrapped. lugos sets no request timeout ([D-57](https://github.com/belenos-org/lugos/blob/main/conformance/divergences.md)): give a deadline with `timeout_signal(ms)` from `lugos.core`. A tool call waits until the run's signal fires, so bound the run the same way.
  - Response size: lugos reads each reply whole and sets no size limit, so the reply goes to the next model call as the agent sent it. Cap it in `transport`, with a response body that raises past your limit; the tool call then ends `tool_failed` and the model receives the short error instead (`tests/acceptance/test_response_cap.py` shows such a transport).
- `A2aConnection`: `tool`, one core `Tool` ready for `define_agent`, and `card`. There is no `close()`: A2A over HTTP has no session.
- `A2aCardInfo`: what lugos read from the card: `name`, `description`, `version`, `endpoint` (an `A2aEndpoint`: `url`, `protocol_version`, `tenant`, the selected interface) and `skills` (`A2aSkill`s: `name`, `description`).

## Behaviour

The reference's README describes the behaviour, which this package shares: the interface selection (the first JSON-RPC interface at protocol version 1.0, a patch version accepted), the origin rule, the tool's description and input, the value of a reply, the failures, the questions and their carry `{taskId, contextId, round}`, `max_rounds`, aborts (no `CancelTask` is sent) and recovery after a crash (the message is sent again with the same `messageId`, `<idempotency key>:0`).

One difference ([D-50](https://github.com/belenos-org/lugos/blob/main/conformance/divergences.md)): the reference asks `fetch` not to follow redirects. An `HttpTransport` has no redirect mode, so lugos refuses any 3xx status its transport returns: `a2a_unavailable` at connection, `tool_failed` during a tool call. A transport that follows redirects itself is the caller's choice; `stdlib_transport()` never does.

## Non-goals

- No A2A server, no streaming, no push notifications, no polling and no `CancelTask`.
- No extended card: the public card is read once, at connection.
- No timer, no default transport, no network call of its own and no telemetry.

## Licence

CeCILL-C, as the rest of lugos ([LICENSE](https://github.com/belenos-org/lugos/blob/main/python/a2a/LICENSE), [LICENSE.fr](https://github.com/belenos-org/lugos/blob/main/python/a2a/LICENSE.fr)).
