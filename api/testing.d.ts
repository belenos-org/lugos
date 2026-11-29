// SPDX-License-Identifier: CECILL-C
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
/** The shape of `fetch` that recordReplay accepts and returns. */
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
export type RecordReplayOptions = {
    /** Folder of cassette files, one JSON file per exchange. */
    readonly dir: string;
    readonly mode: 'replay' | 'record';
    /** Record mode only: the fetch that reaches the real service. Defaults to the global fetch. */
    readonly fetch?: Fetch;
};
/** One recorded exchange, as written to `<dir>/<nnn>-<method>-<path>.json`. */
export type Cassette = {
    readonly request: {
        readonly method: string;
        readonly url: string;
        readonly headers: Readonly<Record<string, string>>;
        readonly body: string;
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
 * whose method, URL and normalized body match, and rejects when none does. Record calls
 * `options.fetch` and writes each exchange, with secret headers and key-like values redacted.
 */
export declare function recordReplay(options: RecordReplayOptions): Fetch;
