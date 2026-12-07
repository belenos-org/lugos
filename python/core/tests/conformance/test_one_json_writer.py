# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Every Python package writes JSON text through `lugos.core.json_text` (FR-FU19, ADR 0020 §11).

Until M16, seven packages kept their own copy of the ECMAScript number writer; this scan keeps
them from coming back. A writer is recognised by its signs: the shortest round-trip digits read
through `Decimal(repr(...))`, a cited `Number::toString`, or a function named as one.
"""

import re
from pathlib import Path

from lugos.testing import OfflineTestCase

PYTHON = Path(__file__).resolve().parents[3]
WRITER = PYTHON / "core" / "src" / "lugos" / "core" / "_domain" / "model_call.py"
SIGNS = re.compile(r"Decimal\(repr\(|Number::toString|def (json_text|stringify)\(")


class OneJsonWriterTest(OfflineTestCase):
    """No package keeps a private JSON text writer."""

    def test_no_private_writer(self) -> None:
        """FR-FU19: given the sources of every Python package (python/*/src), when they are
        scanned for an ECMAScript number writer, then only lugos.core's json_text has one
        """
        sources = sorted(PYTHON.glob("*/src/**/*.py"))
        self.assertGreater(len(sources), 50)
        self.assertIn(WRITER, sources)
        found = [
            str(path.relative_to(PYTHON))
            for path in sources
            if path != WRITER and SIGNS.search(path.read_text("utf-8"))
        ]
        self.assertEqual(found, [])
