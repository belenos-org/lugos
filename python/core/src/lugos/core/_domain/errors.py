# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The errors lugos raises."""


class LugosError(Exception):
    """The base of every error lugos raises. `code` is stable and safe to branch on."""

    def __init__(self, code: str, message: str) -> None:
        """Keep the code beside the message."""
        super().__init__(message)
        self.code = code
        self.message = message


class LugosConfigError(LugosError):
    """A configuration or programming mistake, raised by `define_agent` and by value objects."""

    def __init__(self, message: str) -> None:
        """Raise with the code `config_invalid`."""
        super().__init__("config_invalid", message)
