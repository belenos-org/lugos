# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The distribution's package: typed, its public names its own and each one used by a usage test."""

import importlib
import importlib.resources
import json
import re
from pathlib import Path

from lugos.testing import OfflineTestCase

USAGE = Path(__file__).resolve().parent / "usage"


class PackageTest(OfflineTestCase):
    """lugos.context is a typed package whose public names are its own."""

    def test_typed_package(self) -> None:
        """The package ships py.typed, and every name of its __all__ is defined."""
        module = importlib.import_module("lugos.context")
        self.assertTrue(importlib.resources.files("lugos.context").joinpath("py.typed").is_file())
        exported: list[str] = list(getattr(module, "__all__", ["__all__ is missing"]))
        self.assertEqual([name for name in exported if not hasattr(module, name)], [])

    def test_usage(self) -> None:
        """FR-PRT17: given the usage tests of lugos.context, when check-usage's rule is applied,
        then every public name is used by a usage test or excluded with a reason
        """
        exported: list[str] = list(importlib.import_module("lugos.context").__all__)
        texts = "\n".join(path.read_text("utf-8") for path in sorted(USAGE.glob("test_*.py")))
        exclusions = USAGE / "exclusions.json"
        excluded: dict[str, str] = (
            json.loads(exclusions.read_text("utf-8")) if exclusions.exists() else {}
        )
        unused = [
            name
            for name in exported
            if not re.search(rf"\b{name}\b", texts) and not excluded.get(name, "").strip()
        ]
        self.assertGreater(len(exported), 0)
        self.assertEqual(unused, [])
