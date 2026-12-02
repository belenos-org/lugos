// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// domain/card.d.ts
import { LugosError } from '@lugos/core';
/** What the remote agent's card declares, as lugos read it at connection. */
export type A2aCardInfo = {
    readonly name: string;
    readonly description?: string;
    readonly version?: string;
    /** The JSON-RPC 1.0 interface lugos selected: every message goes there. */
    readonly endpoint: {
        readonly url: string;
        readonly protocolVersion: string;
        readonly tenant?: string;
    };
    /** The card's skills, untrusted text. */
    readonly skills: readonly {
        readonly name: string;
        readonly description?: string;
    }[];
};
/** A JSON object, as read from the wire. */
export type JsonRecord = Readonly<Record<string, unknown>>;
export declare const isRecord: (value: unknown) => value is JsonRecord;
export declare const unavailable: (message: string) => LugosError;
/** The card as lugos uses it; rejects with `a2a_unavailable` when it is not valid for lugos. */
export declare function readCard(card: unknown, at: string): A2aCardInfo;
/** Refuses an endpoint off the card's origin that the caller did not list. */
export declare function checkOrigin(endpoint: string, base: URL, origins: readonly string[]): void;
/** Refuses a tool name a model cannot call: lugos never rewrites a name. */
export declare function checkName(name: string): string;
/** The card's description followed by each skill's name and description. */
export declare function describe({ description, skills }: A2aCardInfo): string;
// domain/reply.d.ts
import { type ToolElicitation, type ToolError } from '@lugos/core';
/** A failed tool call, as a value for the model. */
export declare const failed: (message: string) => ToolError;
/** What the model receives from a reply (ADR 0011, section 8); `taskId` and `contextId` for a task. */
export type ReplyValue = {
    readonly text: string;
    readonly data?: readonly unknown[];
    readonly files?: readonly Readonly<Record<string, unknown>>[];
    readonly taskId?: string;
    readonly contextId?: string;
};
/** A direct `Message` reply, as its JSON: its parts are the value. */
export declare const messageValue: (message: unknown) => ReplyValue;
/** Where the tool call is: its name, and the round of the message just sent. */
export type Round = {
    readonly name: string;
    readonly round: number;
    readonly maxRounds: number;
};
/** A `Task` reply, as its JSON: a value, an ask, or a failure naming its state. */
export declare function taskOutcome(task: unknown, { name, round, maxRounds }: Round): ReplyValue | ToolElicitation | ToolError;
// domain/rounds.d.ts
import { type JsonValue, type ToolError } from '@lugos/core';
/** The message a tool call sends: its round, its text, and the task it continues, if any. */
export type Send = {
    readonly round: number;
    readonly text: string;
    readonly task?: {
        readonly taskId: string;
        readonly contextId: string;
    };
};
/** The message to send, or why none is sent. */
export declare function startOf(input: unknown, carry: JsonValue | undefined, answer: JsonValue | undefined): Send | ToolError;
// index.d.ts
export type { A2aCardInfo } from './domain/card.ts';
export type { A2aConnection, A2aOptions, Fetch } from './runtime/connect.ts';
export { connectA2a } from './runtime/connect.ts';
// runtime/connect.d.ts
import { type Effect, type Tool } from '@lugos/core';
import { type A2aCardInfo } from '../domain/card.ts';
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
export type A2aOptions = {
    /** The agent's base URL: its card is read at `<url>/.well-known/agent-card.json`. */
    readonly url: string | URL;
    /** The caller's `fetch`: the only way out to the network. */
    readonly fetch: Fetch;
    /** Headers added to every request, the card's included, read at each request (credentials). */
    readonly headers?: () => Readonly<Record<string, string>>;
    /** The tool's name. Default: the card's name, which must then be a valid tool name. */
    readonly name?: string;
    /** Other origins the card's endpoint may be on. Default: none but the URL's. */
    readonly origins?: readonly string[];
    /** The tool's effect. Default `external`. */
    readonly effect?: Effect;
    readonly needsApproval?: Tool['needsApproval'];
    /** How many times one tool call may ask for input. Default 10. */
    readonly maxRounds?: number;
};
export type A2aConnection = {
    /** One tool for the remote agent. */
    readonly tool: Tool;
    /** What the card declares, read once at connection. */
    readonly card: A2aCardInfo;
};
/**
 * Connects to an A2A 1.0 agent over JSON-RPC: reads its card once and returns one tool for it.
 * Rejects with `LugosError` code `a2a_unavailable` when the card cannot be read or is not usable,
 * and with `LugosConfigError` for invalid options, names, headers or an unlisted origin.
 */
export declare function connectA2a(options: A2aOptions): Promise<A2aConnection>;
