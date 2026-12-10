# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Hand-written wire fixtures, the reference's `test/support/wire.ts`.

Handlers written in the tests for what the server will not produce, such as the ACTS golden
payloads. They do not go through the server of `server.py`.
"""

import json
from collections.abc import Sequence

from lugos.core import AbortSignal, HttpRequest, HttpResponse

from .server import Handler, JsonObject, as_object, card_url, respond


def wire_fixture(base: str, card: JsonObject, replies: Sequence[JsonObject]) -> Handler:
    """Serve `card` under `base`, then answer the n-th JSON-RPC request with `replies[n]`.

    The reply's `id` is replaced by the id of the request (the adaptation every golden payload
    needs); a reply without an `id` is served as it is. Any other request, or one past the last
    reply, gets a 404.
    """
    at = card_url(base)
    served = [0]

    async def handle(request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        del signal
        if request.method == "GET" and request.url == at:
            return respond(200, card)
        if request.method != "POST" or served[0] >= len(replies):
            return respond(404, "Not Found", "text/plain")
        reply = replies[served[0]]
        served[0] += 1
        body = as_object(json.loads(request.body))
        return respond(200, reply | {"id": body.get("id")} if "id" in reply else reply)

    return handle
