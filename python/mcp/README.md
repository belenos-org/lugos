# lugos-mcp (Python)

> **Status: pre-alpha, not on PyPI yet: this package installs from the repository.** Milestone M19, wave 4. The Python implementation of [`@lugos/mcp`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/mcp/README.md): `connect_mcp` lists an MCP 2026-07-28 server's tools as lugos tools, with annotations mapped to effects, and a server's questions during a tool call become interrupts that a resume answers.

**Usage tests:** [python/mcp/tests/usage/](https://github.com/belenos-org/lugos/tree/main/python/mcp/tests/usage), one complete offline program per task (connect, decide effects, answer a server's question, follow rounds of questions, recover after a crash, read tool results, stop a tool call, handle an unavailable server, keep tool names apart).

## Purpose

Uses the tools of an MCP 2026-07-28 server from a lugos agent ([ADR 0010](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0010-mcp-client-and-otel.md); [ADR 0024](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0024-python-protocol-ports.md), section 4). The server's tools become plain lugos `Tool`s, and their annotations relax a safeguard only when the caller trusts the server. The protocol is written on the wire, with no MCP SDK: JSON-RPC 2.0 over HTTP POST, the stateless 2026-07-28 lifecycle, a JSON or SSE answer.

- **Explicit connection.** The caller passes the server's URL and the `HttpTransport` that reaches it: there is no default server, no default transport and no environment read, so nothing reaches the network but the caller's URL through the caller's transport. Credentials go in a `headers` callback, read at each request.
- **Listed once.** `connect_mcp` discovers the server, lists every page of its tools once and returns them; as in the official SDK, a page that repeats the previous page's tools and its own cursor ends the listing, and a listing still unfinished after 64 pages is `mcp_unavailable`. The protocol version is pinned to 2026-07-28, without fallback: a server that cannot be reached or does not speak it makes `connect_mcp` raise `LugosError` code `mcp_unavailable`. A redirect is never followed ([D-51](https://github.com/belenos-org/lugos/blob/main/conformance/divergences.md)): a 3xx answer is `mcp_unavailable` at connection and `tool_failed` during a tool call.
- **Names are never rewritten.** A tool's name is `prefix + MCP name`; a name outside `^[a-zA-Z0-9_-]{1,64}$` or listed twice raises `LugosConfigError` naming the tool. Drop it with `include`.
- **Server questions are interrupts.** When a server answers a tool call with `input_required` and a form, the run interrupts; the resume calls the tool again with the answer and the server's `requestState`, in this process or another.
- **Depends on `lugos-core` and `lugos-hitl` only** (its form rule), and on the standard library's `json`, `base64` and `codecs`.

## Install

Not on PyPI yet: install it from the repository, with `lugos-hitl` and `lugos-core` from the same repository, so that every lugos package comes from the same code:

```sh
pip install lugos-mcp@git+https://github.com/belenos-org/lugos#subdirectory=python/mcp \
  lugos-hitl@git+https://github.com/belenos-org/lugos#subdirectory=python/hitl \
  lugos-core@git+https://github.com/belenos-org/lugos#subdirectory=python/core
```

It needs Python 3.11 or later.

## Example

The server here is a few lines answering the wire in process; an application passes its HTTP transport (such as `lugos.provider_http`'s `stdlib_transport()`) and the server's real URL instead.

```python runnable
import asyncio
import json

from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    HttpResponse,
    TextDeltaPart,
    ToolCall,
    define_agent,
)
from lugos.mcp import connect_mcp
from lugos.testing import fake_model


async def body(data: bytes):
    yield data


class Catalogue:
    """A server with one read-only tool, answering MCP 2026-07-28 in JSON."""

    async def send(self, request, signal):
        message = json.loads(request.body)
        tool = {
            "name": "count",
            "description": "Counts the books.",
            "inputSchema": {"type": "object"},
            "annotations": {"readOnlyHint": True},
        }
        result = {
            "server/discover": {"supportedVersions": ["2026-07-28"], "capabilities": {"tools": {}}},
            "tools/list": {"tools": [tool]},
            "tools/call": {"content": [{"type": "text", "text": "42 books"}]},
        }[message["method"]]
        answer = {
            "jsonrpc": "2.0",
            "id": message["id"],
            "result": {"resultType": "complete", **result},
        }
        headers = {"content-type": "application/json"}
        return HttpResponse(status=200, headers=headers, body=body(json.dumps(answer).encode()))


async def main() -> None:
    connection = await connect_mcp(
        url="http://catalogue.test/mcp",
        transport=Catalogue(),
        headers=lambda: {"authorization": "Bearer example-token"},  # read at each request
        prefix="catalogue_",  # one prefix per server keeps names apart
        trust=True,  # this server is ours: its readOnlyHint makes `count` a read tool
    )
    print([f"{tool.name}: {tool.effect}" for tool in connection.tools])  # ['catalogue_count: read']
    agent = define_agent(
        name="librarian",
        model=fake_model(
            [
                [
                    ToolCall(call_id="c1", name="catalogue_count", input="{}"),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ],
                [
                    TextDeltaPart(delta="There are 42 books."),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ],
            ]
        ),
        tools=connection.tools,
        budget=Budget(max_steps=2),
    )
    result = await agent.run("How many books?").result
    print(result.stop_reason, result.output)  # end There are 42 books.
    await connection.close()


asyncio.run(main())
```

## API surface

Everything public is listed in `lugos.mcp.__all__`; the snapshot is [python/api/mcp.pyi](https://github.com/belenos-org/lugos/blob/main/python/api/mcp.pyi). The behaviour is the reference's: see [`@lugos/mcp`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/mcp/README.md) for the details, the effect table and the server-question rules. The reference's option object is keyword arguments here, and its `fetch` is the core's `HttpTransport`.

- `connect_mcp(*, url, transport, headers=None, prefix="", include=None, trust=False, effects=None, needs_approval=None, max_rounds=10, ids=random_ids, meta=None, signal=None)`: connects, lists the tools once and returns an `McpConnection`. `url` and `transport` are required. `headers()` is read at each request; `include(info)` keeps a tool, and a dropped tool's name is not checked; `trust` is a bool or `trust(info)`; `effects` pins a tool's effect by its MCP name, whatever the trust (a key naming no listed tool raises `LugosConfigError`); `needs_approval(info)` gives a tool's `needs_approval`, since lugos sets no approval policy; `max_rounds` bounds the `input_required` results of one tool call, a positive `int`; `ids` prefixes each connection's JSON-RPC request ids with `lugos-<id>:`; `meta(ctx)` gives keys set in `params._meta` of each `tools/call`, and a key the protocol reserves ends the tool call `tool_failed` with nothing sent; `signal` ends the connection's requests, and once it fires `connect_mcp` raises its reason, unwrapped.
- `McpConnection`: `tools`, a tuple of core `Tool`s ready for `define_agent`, and `close()`, after which a tool call fails with `tool_failed` and sends nothing.
- `McpToolInfo(name, title=None, description=None, annotations={})`: what the server declares about one tool, as `include`, `trust` and `needs_approval` receive it: the MCP name, without the prefix, and the annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`, `title`), empty when it declares none.

Each tool has the server's `description` and its `inputSchema` verbatim (a `$ref` stays a `$ref`), no `validate`, and an `execute` that sends `tools/call` with the run's signal. The model receives the result's `structuredContent` when present, else its `content` list; `isError: true`, a JSON-RPC error or a transport error gives a `tool_failed` error with the server's text, as a value; arguments that are not a JSON object give `input_invalid` and send nothing. An aborted run abandons the request through the transport's signal, and the run ends `aborted`.

**Waiting.** lugos sets no request timeout, where the reference's client SDK fails a request after 60 s ([D-57](https://github.com/belenos-org/lugos/blob/main/conformance/divergences.md)): a server that never answers holds `connect_mcp` until its `signal` fires, and a tool call until the run's signal does. Give both a deadline with `timeout_signal(ms)` from `lugos.core`: `await connect_mcp(url=..., transport=..., signal=timeout_signal(10_000))`, then `agent.run(input, signal=timeout_signal(120_000))`.

**Response size.** lugos reads each response whole and sets no size limit: a tool result goes to the next model call as the server sent it. Cap it in the transport you pass, with a response body that raises past your limit; the tool call then ends `tool_failed` and the model receives the short error instead (`tests/unit/test_response_cap.py` shows such a transport).

Server questions: a form-mode `elicitation/create` request, checked with `lugos.hitl`'s form rule, interrupts the run with an elicitation request; several questions interrupt one after another, in key order. Resumed approved, the answer is checked against the form again, then `tools/call` goes out with the same arguments, `inputResponses` `{key: {"action": "accept", "content": ...}}` and exactly the server's `requestState`. A `requestState` with no question is retried at once. Past `max_rounds`, a URL-mode question, a sampling request or a form outside MCP's rules ends the call `tool_failed`; a denied question is not sent to the server. The `requestState` is stored at rest in the serialized run state your stores hold: protect them as you would a session store.

## Non-goals

- No MCP server, no resources, prompts, sampling or roots, and no OAuth: credentials go through `headers` or the transport.
- No other protocol version, no redirect followed, no default server, transport or approval policy.
- No timer, no network call of its own and no telemetry.

## Licence

CeCILL-C, as the rest of lugos ([LICENSE](https://github.com/belenos-org/lugos/blob/main/python/mcp/LICENSE), [LICENSE.fr](https://github.com/belenos-org/lugos/blob/main/python/mcp/LICENSE.fr)).
