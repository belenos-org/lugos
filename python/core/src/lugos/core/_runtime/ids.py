# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The default `IdGen`: random UUIDs. The only file of the core that reads randomness."""

import uuid

from .._ports.clock import IdGen


class _RandomIds:
    def next(self) -> str:
        return str(uuid.uuid4())


random_ids: IdGen = _RandomIds()
"""Random version-4 UUIDs."""
