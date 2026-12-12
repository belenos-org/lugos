# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""D-60, the gap that this package closes (ADR 0029, section 6): FR-PLG8."""

from pathlib import Path

from lugos.testing import OfflineTestCase

ROOT = Path(__file__).resolve().parents[4]


class DivergenceTest(OfflineTestCase):
    """The router and the plugin are compared in `test_router.py`, so no gap is left."""

    def test_divergence_closed(self) -> None:
        """FR-PLG8: given both entries of `test_router.py`, when the divergences and the Python
        parity map are read, then D-60 is closed and no gap of the map cites it
        """
        conformance = ROOT / "conformance"
        rows = (conformance / "divergences.md").read_text("utf-8").splitlines()
        [row] = [row for row in rows if row.startswith("| D-60 |")]
        self.assertTrue(row.startswith("| D-60 | **Closed"), row[:60])
        self.assertNotIn("D-60", (conformance / "parity" / "python.md").read_text("utf-8"))
