# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The tools of an MCP 2026-07-28 server as lugos tools. Only the names of `__all__` are public.

`connect_mcp` speaks the protocol on the wire, over the caller's `HttpTransport`, without the
official SDK (ADR 0024, section 4); nothing else in this package opens a connection.
"""

from ._domain.tools import McpToolInfo
from ._runtime.connect import McpConnection, connect_mcp

__all__ = ["McpConnection", "McpToolInfo", "connect_mcp"]
