// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// domain/cut.d.ts
import type { Message } from '@lugos/core';
/** The planned messages split for a summary: the head is summarised, the tail kept. */
export type Cut = {
    readonly system: readonly Message[];
    readonly head: readonly Message[];
    readonly tail: readonly Message[];
};
/**
 * The head holds the first `floor((S − keepSteps) / chunkSteps) × chunkSteps` of the `S` units
 * and every non-system message before them; the tail, the rest without provider data. Undefined
 * when the head holds no unit.
 */
export declare function cut(messages: readonly Message[], keepSteps: number, chunkSteps: number): Cut | undefined;
// domain/redact.d.ts
import type { Message, Middleware } from '@lugos/core';
/** Where a text comes from: a user message, an assistant message, a tool call or a tool result. */
export type RedactWhere = 'user' | 'assistant' | 'tool.arguments' | 'tool.result';
/** The caller's redaction: `text` with what must not leave the process replaced. Synchronous. */
export type Redact = (text: string, where: RedactWhere) => string;
/**
 * `messages` with each user, assistant, tool-call and tool-result text redacted, the text parts of
 * tool content as tool results; media parts are kept as they are.
 */
export declare function redactMessages(messages: readonly Message[], redact: Redact): Message[];
/** A middleware whose `prepareModel` redacts the messages of each model request. Put it last. */
export declare function redaction(redact: Redact): Middleware;
// index.d.ts
export type { Redact, RedactWhere } from './domain/redact.ts';
export { redaction, redactMessages } from './domain/redact.ts';
export type { CompactionMemo, CompactionOptions } from './runtime/compaction.ts';
export { compaction } from './runtime/compaction.ts';
export type { ToolSelectionOptions } from './runtime/tool-selection.ts';
export { toolSelection } from './runtime/tool-selection.ts';
// runtime/compaction.d.ts
import { type Message, type Middleware, type PrepareContext, type ReportedUsage, type Usage } from '@lugos/core';
/** The caller's store of summaries, by key: a `Map` fits. Its lifetime and scope are the caller's. */
export type CompactionMemo = {
    get(key: string): string | undefined | Promise<string | undefined>;
    set(key: string, text: string): unknown;
};
/**
 * `trigger` sees the planned messages, their size with the tools as JSON bytes (an upper bound on
 * tokens for text) and the run's usage so far; as in the core's input bound, each image or file
 * part counts `mediaTokens` (default `MEDIA_TOKENS`) instead of its base64 `data`, an estimate,
 * while a URL part's own bytes still count: give it the budget's `mediaTokens`. `summarize` writes
 * the summary of the head, given the hook context of that step (its run id, context and signal);
 * the head keeps its media parts, which survive only through that text. Its `usage`, if any, goes
 * to `onUsage`, never to the run's budget. The last `keepSteps` steps are kept verbatim and the
 * cut moves by `chunkSteps` steps, both integers ≥ 1. `namespace` tells apart two compactions
 * that share one `memo`. The memo key holds neither the run nor its context: a summarizer whose
 * behaviour depends on them needs one memo, or one `namespace`, per tenant.
 */
export type CompactionOptions<Context = unknown> = {
    readonly trigger: (view: {
        readonly messages: readonly Message[];
        readonly requestBytes: number;
        readonly usage: Usage;
    }) => boolean;
    readonly summarize: (head: readonly Message[], ctx: PrepareContext<Context>) => Promise<{
        readonly text: string;
        readonly usage?: ReportedUsage;
    }>;
    readonly keepSteps: number;
    readonly chunkSteps: number;
    readonly memo: CompactionMemo;
    readonly namespace?: string;
    readonly onUsage?: (usage: ReportedUsage, ctx: PrepareContext<Context>) => void;
    readonly mediaTokens?: number;
};
/** A middleware whose `prepareModel` replaces the head of long transcripts with a summary. */
export declare function compaction<Context = unknown>(options: CompactionOptions<Context>): Middleware<Context>;
// runtime/hash.d.ts
/** The SHA-256 of the UTF-8 encoding of `text`, in lower-case hexadecimal. */
export declare function sha256(text: string): Promise<string>;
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
