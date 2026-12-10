# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A2UI v1.0 surfaces from tool results, checked against a closed catalogue (ADR 0006).

Only the names of `__all__` are public.
"""

from ._domain.catalog import Catalog, CatalogComponent, read_catalog
from ._domain.messages import A2uiError, A2uiErrorCode, check_messages
from ._runtime.carriers import A2uiActivity, A2uiPayload, a2ui_activity, a2ui_payload

__all__ = [
    "A2uiActivity",
    "A2uiError",
    "A2uiErrorCode",
    "A2uiPayload",
    "Catalog",
    "CatalogComponent",
    "a2ui_activity",
    "a2ui_payload",
    "check_messages",
    "read_catalog",
]
