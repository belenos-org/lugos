# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Every Python package writes JSON text through `lugos.core.json_text` (FR-FU19, ADR 0020 §11).

Until M16, seven packages kept their own copy of the ECMAScript number writer; this scan keeps
them from coming back. A writer is recognised by its signs: the shortest round-trip digits read
through `Decimal(repr(...))` or a decimal's `as_tuple()`, a cited `Number::toString`, a function
named as one, an exponent written with its sign as ECMAScript does, lone surrogates escaped as
`JSON.stringify` does, or compact `json.dumps` separators (lugos-vgz, M16 judgment N-8).
"""

import re
import tempfile
from pathlib import Path

from lugos.testing import OfflineTestCase

PYTHON = Path(__file__).resolve().parents[3]
WRITER = Path("core") / "src" / "lugos" / "core" / "_domain" / "model_call.py"
SIGNS = re.compile(
    "|".join(
        [
            r"Decimal\(repr\(",
            r"\.as_tuple\(\)",
            r"Number::toString",
            r"def (json_text|stringify)\(",
            r"""e\{["']\+["'] if""",
            r"\\ud800-\\udfff",
            r"""separators=\(\s*["'],["']\s*,\s*["']:["']\s*\)""",
        ]
    )
)


def private_writers(root: Path) -> list[str]:
    """Return the sources under `root/*/src` that hold a JSON text writer, but for json_text's."""
    return [
        str(path.relative_to(root))
        for path in sorted(root.glob("*/src/**/*.py"))
        if path.relative_to(root) != WRITER and SIGNS.search(path.read_text("utf-8"))
    ]


# Renamed copies of json_text's idioms, one per planted module (lugos-vgz, M16 judgment N-8).
PLANTED = {
    "digits": "def number(value):\n    return Decimal(str(value)).normalize().as_tuple()\n",
    "exponent": "def mantissa(m, n):\n    return f\"{m}e{'+' if n > 0 else '-'}{abs(n - 1)}\"\n",
    "surrogates": 'def escape(text):\n    return re.sub("[\\ud800-\\udfff]", hexed, text)\n',
    "compact": 'def text(value):\n    return json.dumps(value, separators=(",", ":"))\n',
}


class OneJsonWriterTest(OfflineTestCase):
    """No package keeps a private JSON text writer."""

    def test_no_private_writer(self) -> None:
        """FR-FU19: given the sources of every Python package (python/*/src), when they are
        scanned for an ECMAScript number writer, then only lugos.core's json_text has one
        """
        sources = sorted(PYTHON.glob("*/src/**/*.py"))
        self.assertGreater(len(sources), 50)
        self.assertIn(PYTHON / WRITER, sources)
        self.assertEqual(private_writers(PYTHON), [])

    def test_renamed_writers_are_found(self) -> None:
        """lugos-vgz: given planted modules that copy json_text's idioms under other names (digits
        through as_tuple, a signed exponent, lone-surrogate escapes, compact json.dumps), when
        they are scanned, then each is found, and json_text's own file is not
        """
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name, source in PLANTED.items():
                module = root / name / "src" / "lugos" / name / "writer.py"
                module.parent.mkdir(parents=True)
                module.write_text(source, "utf-8")
            (root / WRITER).parent.mkdir(parents=True)
            (root / WRITER).write_text((PYTHON / WRITER).read_text("utf-8"), "utf-8")
            self.assertEqual(
                private_writers(root),
                [f"{name}/src/lugos/{name}/writer.py" for name in sorted(PLANTED)],
            )
