// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// domain/rounds.d.ts
import { type JsonValue, type ToolElicitation, type ToolError } from '@lugos/core';
/** What a `tools/call` sends: the answers and the state of the server's latest result, if any. */
export type Send = {
    readonly round: number;
    readonly inputResponses?: {
        readonly [key: string]: {
            action: 'accept';
            content: JsonValue;
        };
    };
    readonly requestState?: string;
};
/** The next `tools/call` to send, or the call's end: an ask, or an error for the model. */
export type Step = {
    readonly kind: 'send';
    readonly send: Send;
} | {
    readonly kind: 'done';
    readonly value: ToolElicitation | ToolError;
};
/**
 * Where a call starts: a first `tools/call`, or, when it runs again with the user's `answer`,
 * the next question of the same result, or the retry with every answer, checked again first.
 */
export declare function startOf(carried: JsonValue | undefined, answer: JsonValue | undefined): Step;
/**
 * What follows the server's input-required result in round `round`: an immediate retry when it
 * asks nothing, else an ask for its first question in key order; past `maxRounds`, an error.
 */
export declare function nextOf(result: {
    readonly inputRequests?: Readonly<Record<string, unknown>> | undefined;
    readonly requestState?: string | undefined;
}, round: number, maxRounds: number): Step;
// domain/tools.d.ts
import { type Effect, type JsonSchema, type Tool, type ToolError } from '@lugos/core';
/** What the server declares about one of its tools: the caller's options decide on it. */
export type McpToolInfo = {
    /** The tool's name on the server, without the prefix. */
    readonly name: string;
    readonly title?: string;
    readonly description?: string;
    /** The server's hints, empty when it declares none: untrusted unless the caller trusts it. */
    readonly annotations: {
        readonly title?: string | undefined;
        readonly readOnlyHint?: boolean | undefined;
        readonly destructiveHint?: boolean | undefined;
        readonly idempotentHint?: boolean | undefined;
        readonly openWorldHint?: boolean | undefined;
    };
};
/** Refuses a name outside `NAME` or shared by two tools: lugos never rewrites a name. */
export declare function checkNames(names: readonly string[]): void;
/** A JSON object, such as the arguments of a tool call. */
export declare const isObject: (value: unknown) => value is Readonly<Record<string, unknown>>;
/** A JSON object, such as a JSON Schema document or a form's answer. */
export declare const isJsonSchema: (value: unknown) => value is JsonSchema;
/** The listed tool's `inputSchema`, verbatim; anything parsed from the wire is JSON. */
export declare function schemaOf(tool: {
    readonly name: string;
    readonly inputSchema: unknown;
}): JsonSchema;
/**
 * ADR 0010, section 3: only a trusted server's hints relax a safeguard; untrusted or absent
 * hints give `external` and no `idempotent`. `pinned`, the caller's `effects` entry, wins.
 */
export declare function effectOf(info: McpToolInfo, trusted: boolean, pinned: Effect | undefined): Pick<Tool, 'effect' | 'idempotent'>;
/** The part of a `tools/call` result that reaches the model. */
export type CallOutcome = {
    readonly content?: readonly unknown[] | undefined;
    readonly structuredContent?: unknown;
    readonly isError?: boolean | undefined;
};
/** The structured content, else the content array; a tool error carries the server's text. */
export declare function outputOf(result: CallOutcome): unknown;
/** A failed tool call, as a value for the model (ADR 0010, section 2). */
export declare const failed: (message: string) => ToolError;
// index.d.ts
export type { McpToolInfo } from './domain/tools.ts';
export type { Fetch, McpConnection, McpOptions } from './runtime/connect.ts';
export { connectMcp } from './runtime/connect.ts';
// runtime/connect.d.ts
import { type Effect, type IdGen, type Tool, type ToolContext } from '@lugos/core';
import { type McpToolInfo } from '../domain/tools.ts';
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
export type McpOptions = {
    /** The server's endpoint: there is no default server. */
    readonly url: string | URL;
    /** The caller's `fetch`: the only way out to the network. */
    readonly fetch: Fetch;
    /** Headers added to every request, read at each request (credentials). */
    readonly headers?: () => Readonly<Record<string, string>>;
    /** Prepended to every tool name: one per server keeps names apart. */
    readonly prefix?: string;
    /** Keeps a listed tool; a dropped tool is not checked. Default: every listed tool. */
    readonly include?: (tool: McpToolInfo) => boolean;
    /** Whether the server's annotations may relax a safeguard. Default `false`. */
    readonly trust?: boolean | ((tool: McpToolInfo) => boolean);
    /** A tool's effect by its MCP name, whatever the trust; a key no listed tool has is refused. */
    readonly effects?: Readonly<Record<string, Effect>>;
    /** A tool's `needsApproval`, from what the server declares about it. */
    readonly needsApproval?: (tool: McpToolInfo) => Tool['needsApproval'];
    /** How many times one tool call may ask for input. Default 10. */
    readonly maxRounds?: number;
    /** The source of each connection's request id prefix. Default: random UUIDs. */
    readonly ids?: IdGen;
    /**
     * Keys set in `params._meta` of each `tools/call`, every round included, read with the tool
     * call's context at each request: for example a run's trace context. A key the protocol
     * reserves (`progressToken`, `io.modelcontextprotocol/…`) fails the tool call. Default: none.
     */
    readonly meta?: (ctx: ToolContext) => Readonly<Record<string, string>>;
};
export type McpConnection = {
    /** The server's tools, listed once, at connection. */
    readonly tools: readonly Tool[];
    close(): Promise<void>;
};
/**
 * Connects to an MCP 2026-07-28 server and lists its tools once. Rejects with `LugosError` code
 * `mcp_unavailable` when the server cannot be reached or does not speak 2026-07-28, and with
 * `LugosConfigError` for invalid options or tool names.
 */
export declare function connectMcp(options: McpOptions): Promise<McpConnection>;
// runtime/distinct-ids.d.ts
/**
 * The SDK's transport interface, as far as the wrapper uses it, without naming SDK types: `M` is
 * a JSON-RPC message, `O` the send options, `E` what comes with a received message.
 */
export type Wire<M extends object, O, E> = {
    start(): Promise<void>;
    close(): Promise<void>;
    send(message: M, options?: O): Promise<void>;
    readonly hasPerRequestStream?: boolean;
    sessionId?: string | undefined;
    onclose?: (() => void) | undefined;
    onerror?: ((error: Error) => void) | undefined;
    onmessage?: ((message: M, extra?: E) => void) | undefined;
    setProtocolVersion?: ((version: string) => void) | undefined;
    setSupportedProtocolVersions?: ((versions: string[]) => void) | undefined;
};
/** `inner`, with each outgoing request id prefixed by `tag` and each response's id restored. */
export declare function distinctIds<M extends object, O, E>(inner: Wire<M, O, E>, tag: string): Wire<M, O, E>;
