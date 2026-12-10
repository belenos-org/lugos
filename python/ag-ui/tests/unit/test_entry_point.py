# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/ag-ui/test/unit/entry-point.test.ts
"""The package resolves through its entry point and exports exactly its public API.

The reference's entry point holds two values, `aguiEvents` and `aguiHandler`; its types are
erased. Python's types are values too, so the test compares the public functions: the two, plus
`agui_event_to_json`, which gives the JSON form that a reference event has by construction. The
package also holds the port of `@lugos/elysia` (ADR 0024, section 3): `agui_router`, the
counterpart of its `lugos`, and `asgi_app`, which serves any `Serve` to an ASGI server.
"""

import importlib
import inspect

from lugos.testing import OfflineTestCase


class EntryPointTest(OfflineTestCase):
    """lugos.ag_ui's public functions."""

    def test_exports(self) -> None:
        """exports aguiEvents and aguiHandler"""
        entry = importlib.import_module("lugos.ag_ui")
        names: list[str] = list(getattr(entry, "__all__", []))
        functions = sorted(name for name in names if inspect.isfunction(getattr(entry, name)))
        self.assertEqual(
            functions,
            ["agui_event_to_json", "agui_events", "agui_handler", "agui_router", "asgi_app"],
        )
