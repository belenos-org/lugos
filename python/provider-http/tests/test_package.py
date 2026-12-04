# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The distribution's package, before its first feature."""

import importlib
import importlib.resources

from lugos.testing import OfflineTestCase


class PackageTest(OfflineTestCase):
    """lugos.provider_http is a typed package whose public names are its own."""

    def test_typed_package(self) -> None:
        """The package ships py.typed, and every name of its __all__ is defined."""
        module = importlib.import_module("lugos.provider_http")
        self.assertTrue(
            importlib.resources.files("lugos.provider_http").joinpath("py.typed").is_file()
        )
        exported: list[str] = list(getattr(module, "__all__", ["__all__ is missing"]))
        self.assertEqual([name for name in exported if not hasattr(module, name)], [])
