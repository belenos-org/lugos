# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A remote A2A 1.0 agent as one tool (ADR 0011; ADR 0024, section 4). Only `__all__` is public."""

from ._domain.card import A2aCardInfo, A2aEndpoint, A2aSkill
from ._runtime.connect import A2aConnection, connect_a2a

__all__ = ["A2aCardInfo", "A2aConnection", "A2aEndpoint", "A2aSkill", "connect_a2a"]
