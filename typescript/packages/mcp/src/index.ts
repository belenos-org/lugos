// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The public API of @lugos/mcp. Only what this file exports is public; no type of the MCP SDK
// or of zod appears in it (ADR 0010, section 1).

export type { McpToolInfo } from './domain/tools.ts'
export type { Fetch, McpConnection, McpOptions } from './runtime/connect.ts'
export { connectMcp } from './runtime/connect.ts'
