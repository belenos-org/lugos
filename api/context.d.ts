// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// domain/redact.d.ts
import type { Message, Middleware } from '@lugos/core';
/** Where a text comes from: a user message, an assistant message, a tool call or a tool result. */
export type RedactWhere = 'user' | 'assistant' | 'tool.arguments' | 'tool.result';
/** The caller's redaction: `text` with what must not leave the process replaced. Synchronous. */
export type Redact = (text: string, where: RedactWhere) => string;
/** `messages` with each user, assistant, tool-call and tool-result text redacted. */
export declare function redactMessages(messages: readonly Message[], redact: Redact): Message[];
/** A middleware whose `prepareModel` redacts the messages of each model request. Put it last. */
export declare function redaction(redact: Redact): Middleware;
// index.d.ts
export type { Redact, RedactWhere } from './domain/redact.ts';
export { redaction, redactMessages } from './domain/redact.ts';
export type { ToolSelectionOptions } from './runtime/tool-selection.ts';
export { toolSelection } from './runtime/tool-selection.ts';
// runtime/tool-selection.d.ts
import type { Middleware, PrepareContext, ToolSpec } from '@lugos/core';
/**
 * `select` returns the names of the tools to offer at this step; names not in the request are
 * ignored. `always` names tools offered at every step. `endOn` names the agent's end tool, which
 * is always offered: give it the agent's own `endOn`, which the hook cannot see. A tool chosen
 * by the agent's `toolChoice` goes in `always`.
 */
export type ToolSelectionOptions<Context = unknown> = {
    readonly select: (ctx: PrepareContext<Context>, tools: readonly ToolSpec[]) => readonly string[] | Promise<readonly string[]>;
    readonly always?: readonly string[];
    readonly endOn?: string;
};
/** A middleware whose `prepareModel` hides the tools `select` does not name at each step. */
export declare function toolSelection<Context = unknown>(options: ToolSelectionOptions<Context>): Middleware<Context>;
