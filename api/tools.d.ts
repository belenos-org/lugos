// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// domain/schema.d.ts
import type { JsonSchema, OutputSchema, Tool } from '@lugos/core';
/**
 * A tool's input schema: a Standard Schema that also implements Standard JSON Schema, or a JSON
 * Schema plus a Standard Schema validator. `Input` is the validated value `execute` receives.
 */
export type ToolInputSchema<Input = unknown> = OutputSchema<Input>;
/** A Standard Schema validator of `Value`, as the core's `Tool.validate`. */
export type ToolValidator<Value = unknown> = NonNullable<Tool<Value>['validate']>;
/** The JSON Schema the model sees (the draft 2020-12 input form) and the input validator. */
export declare function readInputSchema<Input>(input: ToolInputSchema<Input>, tool: string): {
    readonly schema: JsonSchema;
    readonly validate: ToolValidator<Input>;
};
// domain/truncation.d.ts
/** What replaces a result whose JSON text exceeds `maxResultBytes`. */
export type TruncatedResult = {
    readonly truncated: true;
    /** The UTF-8 byte length of the result's JSON text. */
    readonly originalBytes: number;
    /** A prefix of the result's JSON text that never splits a character. */
    readonly preview: string;
};
/** The UTF-8 byte length of a text. */
export declare function utf8Length(text: string): number;
/**
 * The smallest valid `maxResultBytes`: the serialized replacement with an empty preview and the
 * longest `originalBytes` a result can have, so every replacement fits the cap.
 */
export declare const minimumResultBytes: number;
/**
 * The replacement of `json`, whose preview is the longest prefix that keeps the serialized
 * replacement within `maxBytes` (at least `minimumResultBytes`). Escapes count at their
 * serialized size, so quote- and backslash-heavy text is covered.
 */
export declare function truncate(json: string, maxBytes: number): TruncatedResult;
// index.d.ts
export type { ToolInputSchema, ToolValidator } from './domain/schema.ts';
export type { TruncatedResult } from './domain/truncation.ts';
export type { ToolDefinition } from './runtime/define-tool.ts';
export { defineTool } from './runtime/define-tool.ts';
// runtime/define-tool.d.ts
import type { Effect, Tool, ToolContext } from '@lugos/core';
import type { ToolInputSchema, ToolValidator } from '../domain/schema.ts';
/**
 * What `defineTool` needs. `input` types the value `execute` receives once validated; `output`,
 * when set, validates what `execute` returns. `timeoutMs` bounds a tool call with the signal
 * `timeoutSignal` returns (default `AbortSignal.timeout`); `maxResultBytes` caps the UTF-8 size
 * of the result's JSON text. `idempotent` declares that executing the tool again with the same
 * `ctx.idempotencyKey` has no further effect.
 */
export type ToolDefinition<Input = unknown, Context = unknown> = {
    readonly name: string;
    readonly description: string;
    readonly input: ToolInputSchema<Input>;
    readonly output?: ToolValidator;
    readonly effect: Effect;
    readonly idempotent?: boolean;
    readonly needsApproval?: Tool<Input, Context>['needsApproval'];
    readonly timeoutMs?: number;
    readonly timeoutSignal?: (ms: number) => AbortSignal;
    readonly maxResultBytes?: number;
    execute(input: Input, ctx: ToolContext<Context>): unknown;
};
/**
 * Returns a core `Tool` whose `inputSchema` is the input schema's draft 2020-12 input form. A
 * value the output schema refuses becomes `output_invalid`, a timeout `tool_timeout`, and a
 * result over `maxResultBytes` a `TruncatedResult`. Throws `LugosConfigError` for a schema
 * without a JSON Schema, a `timeoutMs` that is not a positive number or a `maxResultBytes`
 * that is not an integer of at least 64.
 */
export declare function defineTool<Input, Context = unknown>(definition: ToolDefinition<Input, Context>): Tool<Input, Context>;
