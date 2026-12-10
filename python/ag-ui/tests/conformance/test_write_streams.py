# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""FR-PRO8: the SSE streams that the official AG-UI client reads in the `interop` stage.

`scripts/interop-protocols.ts write python` runs this module alone; it serves six exchanges of
`conformance/fixtures/ag-ui/handler.json` with Python's handler and writes each body to
`conformance/out/python/ag-ui/<case>.sse` (git-ignored). `scripts/interop-protocols.ts check`
then reads them with `@ag-ui/client` and checks each event against `conformance/ag-ui/schema.json`.
"""

from lugos.testing import OfflineAsyncTestCase

from ..support.exchanges import serve_exchange
from ..support.fixtures import FIXTURES, STREAMS, as_list, as_object, read_json

CASES = ("new-run", "run-error", "interrupt", "pending-answer", "resumed-run", "activity")


class WriteStreamsTest(OfflineAsyncTestCase):
    """Python's handler writes one SSE body per interop case."""

    async def test_write_streams(self) -> None:
        """Serve each case's request and write its event stream for the official client."""
        recorded = as_list(read_json(FIXTURES / "handler.json")["exchanges"])
        exchanges = {exchange["name"]: exchange for exchange in map(as_object, recorded)}
        STREAMS.mkdir(parents=True, exist_ok=True)
        for case in CASES:
            answered = await serve_exchange(exchanges[case])
            self.assertEqual((case, answered.status), (case, 200))
            self.assertEqual((case, answered.content_type), (case, "text/event-stream"))
            (STREAMS / f"{case}.sse").write_text(answered.body, "utf-8")
