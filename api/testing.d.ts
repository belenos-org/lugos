// SPDX-License-Identifier: CECILL-C
// contracts.d.ts
import type { ModelPort, ModelRequest, ModelStreamPart } from '@lugos/core';
/** A fixed model call: the request to send, and a reply that satisfies every case. */
export type ModelPortScenario = {
    readonly name: 'text reply' | 'tool-call reply';
    /** The request without its signal: each case adds its own. */
    readonly request: Omit<ModelRequest, 'signal'>;
    /** What a scripted port answers, for example `fakeModel([scenario.reply])`. */
    readonly reply: readonly ModelStreamPart[];
};
/** One contract case: register `run` under `name` with any test runner. It rejects on failure. */
export type ContractCase = {
    readonly name: string;
    run(): Promise<void>;
};
/** The fixed scenarios. A provider records its cassettes for exactly these requests. */
export declare const modelPortScenarios: readonly ModelPortScenario[];
/**
 * The ModelPort contract cases. `makePort(scenario)` returns a fresh port that answers that
 * scenario's request: `fakeModel([scenario.reply])`, or a provider over cassettes recorded for
 * `scenario.request`. Each case calls it once.
 */
export declare function modelPortContract(makePort: (scenario: ModelPortScenario) => ModelPort): ContractCase[];
// deny-network.d.ts
/** One refused network access. */
export type NetworkAttempt = {
    readonly api: 'fetch' | 'WebSocket' | 'EventSource';
    readonly target: string;
};
/** An installed denial: the attempts it refused, and `restore` to put the previous globals back. */
export type NetworkDenial = {
    readonly attempts: readonly NetworkAttempt[];
    restore(): void;
};
/**
 * Replaces `fetch`, `WebSocket` and `EventSource` with stand-ins that record each attempt and
 * refuse it. Instances stack: `restore()` puts back whatever was installed before, so restore
 * them in reverse order. `restore()` is idempotent.
 */
export declare function denyNetwork(): NetworkDenial;
// index.d.ts
import type { Clock, IdGen, ModelPort, ModelRequest, ModelStreamPart } from '@lugos/core';
/** The shape of `fetch` that recordReplay accepts and returns. */
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
export type RecordReplayOptions = {
    /** Folder of cassette files, one JSON file per exchange. */
    readonly dir: string;
    readonly mode: 'replay' | 'record';
    /** Record mode only: the fetch that reaches the real service. Defaults to the global fetch. */
    readonly fetch?: Fetch;
};
/**
 * One part of a recorded multipart body: a text field, or a file kept as its size and SHA-256
 * digest, in hexadecimal groups of eight, rather than its bytes.
 */
export type CassetteFormField = {
    readonly name: string;
    readonly value: string;
} | {
    readonly name: string;
    readonly filename: string;
    readonly type: string;
    readonly size: number;
    readonly sha256: string;
};
/** A request body: text, or a multipart form as its parts in order, without its boundary. */
export type CassetteBody = string | {
    readonly multipart: readonly CassetteFormField[];
};
/** One recorded exchange, as written to `<dir>/<nnn>-<method>-<path>.json`. */
export type Cassette = {
    readonly request: {
        readonly method: string;
        readonly url: string;
        readonly headers: Readonly<Record<string, string>>;
        readonly body: CassetteBody;
    };
    readonly response: {
        readonly status: number;
        readonly headers: Readonly<Record<string, string>>;
        readonly body: string;
    };
};
/** The key-like strings in `text`: bearer tokens, `sk-` keys, UUID-shaped keys, long hex or base64. */
export declare function findKeyLike(text: string): string[];
/**
 * Returns a fetch function backed by cassettes in `dir`. Replay serves the first unused cassette
 * whose method, URL and normalized body match, and rejects when none does. A multipart body
 * matches part by part, whatever its boundary, and a file part by its name, media type, size
 * and SHA-256 digest; its bytes are never written. Record calls
 * `options.fetch` and writes each exchange, with secret headers and key-like values redacted.
 */
export declare function recordReplay(options: RecordReplayOptions): Fetch;
/** One scripted reply: the parts a single model call yields, in order. */
export type Turn = readonly ModelStreamPart[];
/** A scripted `ModelPort` that also exposes every request it received, in order. */
export type FakeModel = ModelPort & {
    readonly requests: readonly ModelRequest[];
};
/**
 * A model port that answers each model call with the next turn of `script`, as given: it neither
 * validates nor repairs a turn. A model call past the script throws synchronously. Once the
 * request's signal is aborted, iteration rejects with `signal.reason`, unwrapped, and yields
 * nothing more. `id` defaults to `fake:model`.
 */
export declare function fakeModel(script: readonly Turn[], options?: {
    readonly id?: string;
}): FakeModel;
/** A clock whose `now()` returns `start`, then advances by `step` milliseconds on each call. */
export declare function fixedClock(start: number, step?: number): Clock;
/** Ids `<prefix>1`, `<prefix>2`, and so on; `prefix` defaults to `id-`. */
export declare function sequentialIds(prefix?: string): IdGen;
