# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Serve lugos agents to AG-UI clients from a FastAPI application (ADR 0029, section 2).

Only the names of `__all__` are public.
"""

from ._runtime.router import lugos_router

__all__ = ["lugos_router"]
