# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The distribution's package: typed, and every public name shown by a usage test."""

import importlib
import importlib.resources
import json
import re
from pathlib import Path

from lugos.testing import OfflineTestCase

USAGE = Path(__file__).resolve().parent / "usage"


class PackageTest(OfflineTestCase):
    """lugos.fastapi is a typed package whose public names are its own and each used."""

    def test_typed_package(self) -> None:
        """The package ships py.typed, and every name of its __all__ is defined."""
        module = importlib.import_module("lugos.fastapi")
        self.assertTrue(importlib.resources.files("lugos.fastapi").joinpath("py.typed").is_file())
        exported: list[str] = list(getattr(module, "__all__", ["__all__ is missing"]))
        self.assertEqual([name for name in exported if not hasattr(module, name)], [])

    def test_usage(self) -> None:
        """FR-PLG13: given lugos.fastapi's __all__, when the usage tests and their exclusions are
        read, then every public name is used by a usage test or excluded with a reason
        """
        module = importlib.import_module("lugos.fastapi")
        exported: list[str] = list(getattr(module, "__all__", []))
        self.assertGreater(len(exported), 0)
        text = "\n".join(path.read_text("utf-8") for path in sorted(USAGE.glob("test_*.py")))
        excluded = json.loads((USAGE / "exclusions.json").read_text("utf-8"))
        unused = [
            name
            for name in exported
            if re.search(rf"\b{name}\b", text) is None and name not in excluded
        ]
        self.assertEqual(unused, [])
