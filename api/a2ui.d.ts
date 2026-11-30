// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// domain/catalog.d.ts
import type { JsonSchema } from '@lugos/core';
/** One component: its closed schema, implicit properties included, and its nesting rules. */
export type CatalogComponent = {
    readonly schema: JsonSchema;
    /** Empty when the catalogue sets no rule, as in A2UI. */
    readonly allowedParents: readonly string[];
    readonly allowedChildren: readonly string[];
};
/** A closed catalogue, as `readCatalog` returns it. */
export type Catalog = {
    readonly catalogId: string;
    readonly components: {
        readonly [name: string]: CatalogComponent;
    };
    readonly defs: {
        readonly [name: string]: JsonSchema;
    };
};
/**
 * Reads the application's closed catalogue, a JSON value it imports. Throws `LugosConfigError`,
 * naming the place, for a catalogue outside the M3 scope: no string `catalogId`, a component
 * without its `component` constant or named `Surface`, a `$ref` outside the document other
 * than to a supported common type, a keyword outside the supported subset, a non-empty
 * `functions`, or `allowedParents` or `allowedChildren` naming an unknown component.
 */
export declare function readCatalog(document: unknown): Catalog;
// domain/common-types.d.ts
import type { JsonObject } from './json.ts';
/** A reference to a common type, by its name in `common_types.json`. */
export declare const COMMON_REF: RegExp;
/** A reference into the catalogue's own `$defs`. */
export declare const LOCAL_REF: RegExp;
export declare const closed: (properties: JsonObject, ...required: string[]) => JsonObject;
/** The supported common types. A value checked as a `ComponentId` references a child. */
export declare const COMMON_TYPES: {
    readonly [name: string]: JsonObject;
};
/** What every component may hold besides its catalogue's properties (`ComponentCommon`). */
export declare const IMPLICIT_PROPERTIES: JsonObject;
/** A tool output `{ a2ui_operations }`: messages of one `createSurface` and nothing else. */
export declare function envelope(catalogId: string): JsonObject;
// domain/json.d.ts
import type { JsonValue } from '@lugos/core';
export type JsonObject = {
    readonly [key: string]: JsonValue;
};
/** The deepest nesting a payload or a catalogue may have; it also bounds self-references. */
export declare const MAX_DEPTH = 64;
/** A2UI ids and extension keys: UAX #31 identifiers (ADR 0006, section 6). */
export declare const IDENTIFIER: RegExp;
export declare const isRecord: (value: unknown) => value is {
    readonly [key: string]: unknown;
};
/** The table's own entry for `key`, never an inherited one. */
export declare const own: <T>(table: {
    readonly [key: string]: T;
}, key?: string) => T | undefined;
/** The JSON Pointer of `key` under `path`, escaped as RFC 6901 requires. */
export declare const pointer: (path: string, key: string | number) => string;
/**
 * The place of the first value that is not plain JSON data nested at most `MAX_DEPTH` deep, or
 * undefined when there is none. A self-referencing object fails at the depth limit.
 */
export declare function notJsonAt(value: unknown, path?: string, depth?: number): string | undefined;
export declare const isJsonObject: (value: unknown) => value is JsonObject;
/** Equality of JSON values, ignoring key order. */
export declare const same: (a: unknown, b: unknown) => boolean;
// domain/messages.d.ts
import type { Catalog } from './catalog.ts';
/** The A2UI error codes. */
export type A2uiErrorCode = 'VALIDATION_FAILED' | 'UNALLOWED_PARENT' | 'UNALLOWED_CHILD';
/** One problem of a payload; `path` is a JSON Pointer into the checked value. */
export type A2uiError = {
    readonly code: A2uiErrorCode;
    readonly surfaceId?: string;
    readonly path: string;
    readonly message: string;
};
/**
 * The errors of a tool output `{ a2ui_operations }` against the catalogue, with paths from the
 * output. Never throws: a value that is not JSON, or cannot be read, is an error.
 */
export declare function checkPayload(catalog: Catalog, value: unknown): A2uiError[];
/**
 * The errors of an `a2ui_operations` list against the catalogue, empty when it is valid: it
 * holds exactly one `version: "1.0"` message with one complete `createSurface` whose
 * `catalogId` is the catalogue's. Never throws, whatever the value.
 */
export declare function checkMessages(catalog: Catalog, payload: unknown): A2uiError[];
// index.d.ts
export type { Catalog, CatalogComponent } from './domain/catalog.ts';
export { readCatalog } from './domain/catalog.ts';
export type { A2uiError, A2uiErrorCode } from './domain/messages.ts';
export { checkMessages } from './domain/messages.ts';
export type { A2uiActivity, A2uiPayload } from './runtime/carriers.ts';
export { a2uiActivity, a2uiPayload } from './runtime/carriers.ts';
// runtime/carriers.d.ts
import type { AgentEvent, JsonValue, Tool } from '@lugos/core';
import type { Catalog } from '../domain/catalog.ts';
/** A tool output that carries one A2UI surface. */
export type A2uiPayload = {
    readonly a2ui_operations: readonly JsonValue[];
};
/** An activity snapshot carrying a valid surface, in the `@ag-ui/a2ui-middleware` convention. */
export type A2uiActivity = {
    readonly messageId: string;
    readonly activityType: 'a2ui-surface';
    readonly content: A2uiPayload;
    readonly replace: true;
};
/**
 * A Standard Schema validator of `{ a2ui_operations: [...] }`, usable as a `defineTool` output.
 * Each error becomes an issue whose message starts with its path, so an invalid interface goes
 * back to the model as `output_invalid`, and the model can repair it.
 */
export declare function a2uiPayload(catalog: Catalog): NonNullable<Tool<A2uiPayload>['validate']>;
/**
 * The `activities` function of an AG-UI handler: a `tool.result` of kind `value` whose output
 * is a valid `{ a2ui_operations }` becomes a replacing `a2ui-surface` snapshot. Anything else
 * gives undefined.
 */
export declare function a2uiActivity(catalog: Catalog): (event: AgentEvent) => A2uiActivity | undefined;
