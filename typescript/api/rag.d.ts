// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// domain/chunker.d.ts
/** Sizes in Unicode code points; `overlap` is below `size`. */
export type ChunkOptions = {
    readonly size: number;
    readonly overlap: number;
};
/** A piece of a document, with the titles of the headings it sits under, outermost first. */
export type Chunk = {
    readonly content: string;
    readonly headingPath: readonly string[];
};
/** Throws `LugosConfigError` unless `size` is a positive integer and `overlap` an integer in [0, size). */
export declare function checkChunkOptions({ size, overlap }: ChunkOptions): void;
/**
 * Cuts a Markdown document into chunks, in document order. The same text and options always
 * give the same chunks. Throws `LugosConfigError` for invalid options, such as `overlap ≥ size`.
 */
export declare function chunkMarkdown(markdown: string, options: ChunkOptions): readonly Chunk[];
// domain/document.d.ts
import type { JsonValue } from '@lugos/core';
import type { ChunkOptions } from './chunker.ts';
/** A document to index. Its `metadata` is copied to each of its chunks. */
export type SourceDocument = {
    readonly documentId: string;
    readonly text: string;
    readonly metadata?: {
        readonly [key: string]: JsonValue;
    };
};
/** NFC, with LF line endings. */
export declare const normalizeText: (text: string) => string;
/** The text whose SHA-256 is the fingerprint of `document`, whose text is already normalized. */
export declare function fingerprintSource(document: SourceDocument, chunking: ChunkOptions, embeddingModel: string): string;
// domain/filter.d.ts
import type { Filter, JsonValue, VectorHit } from '@lugos/core';
/** A retrieved passage: the citation shape that scorers read from `tool.result` events. */
export type Passage = {
    readonly id: string;
    readonly documentId: string;
    readonly content: string;
    readonly similarity: number;
    /** The metadata the caller chose to expose, through the retriever's `sourceKeys`. */
    readonly source: {
        readonly [key: string]: JsonValue;
    };
};
/** The result of retrieval: it abstains exactly when no passage remains. */
export type Retrieval = {
    readonly abstain: boolean;
    readonly passages: readonly Passage[];
};
/**
 * Returns a frozen copy of a mandatory filter and of each clause, so a later change by the caller
 * cannot empty it; throws `LugosConfigError` when it or a clause is empty.
 */
export declare function checkMandatory(filter: Filter): Filter;
/** The mandatory clauses followed by the others: a key of `extra` never replaces a mandatory one. */
export declare const combine: (mandatory: Filter, extra: Filter) => Filter;
/**
 * The passages among `hits`: those whose metadata satisfies `filter`, by similarity descending
 * and equal similarities by `id`, at most `topK`, then those at or above `minSimilarity`.
 */
export declare function select(hits: readonly VectorHit[], filter: Filter, options: {
    readonly topK: number;
    readonly minSimilarity: number | undefined;
    readonly sourceKeys: readonly string[];
}): Retrieval;
// domain/grounding.d.ts
import type { Message } from '@lugos/core';
/**
 * The ids of the passages that the results of `tool` returned in `messages`. A result without
 * the citation shape, such as a truncated one, an error or a denial, retrieves nothing: a hidden
 * passage can never ground a citation.
 */
export declare function retrievedIds(messages: readonly Message[], tool: string): ReadonlySet<string>;
/** The distinct cited ids that were not retrieved, in the order they are first cited. */
export declare const ungrounded: (cited: readonly string[], retrieved: ReadonlySet<string>) => readonly string[];
/** The default guidance: it names the ungrounded ids, quoted as JSON strings. */
export declare const groundingFeedback: (ids: readonly string[], tool: string) => string;
// index.d.ts
export type { Chunk, ChunkOptions } from './domain/chunker.ts';
export { chunkMarkdown } from './domain/chunker.ts';
export type { SourceDocument } from './domain/document.ts';
export type { Passage, Retrieval } from './domain/filter.ts';
export type { GroundedCitationsOptions } from './runtime/grounding.ts';
export { groundedCitations } from './runtime/grounding.ts';
export type { IndexOptions, IndexReport, ListableVectorPort } from './runtime/indexing.ts';
export { indexDocuments } from './runtime/indexing.ts';
export type { MandatoryFilter, RetrievalInput, RetrieveOptions, Retriever, RetrieverOptions, } from './runtime/retriever.ts';
export { retrievalTool, retriever } from './runtime/retriever.ts';
// runtime/fingerprint.d.ts
/** The SHA-256 of the UTF-8 encoding of `text`, in lower-case hexadecimal. */
export declare function sha256(text: string): Promise<string>;
// runtime/grounding.d.ts
import type { AssistantMessage, Middleware } from '@lugos/core';
export type GroundedCitationsOptions = {
    /** The passage ids a reply cites: the application decides where its citations live. */
    readonly cited: (reply: AssistantMessage) => readonly string[];
    /** The name of the retrieval tool whose results ground citations; `search` by default. */
    readonly tool?: string;
    /** The guidance sent to the model, from the distinct ungrounded ids in citation order. */
    readonly feedback?: (ids: readonly string[]) => string;
};
/**
 * A middleware whose `afterModel` hook guides the model when the reply cites a passage id that
 * no earlier result of `tool` in this run returned. A citation in the same reply as its search is
 * not grounded yet, and a truncated result retrieves nothing. It checks grounding only: which
 * reply means abstaining is the application's rule.
 */
export declare function groundedCitations(options: GroundedCitationsOptions): Middleware;
// runtime/indexing.d.ts
import type { EmbeddingPort, VectorPort } from '@lugos/core';
import { type ChunkOptions } from '../domain/chunker.ts';
import { type SourceDocument } from '../domain/document.ts';
/**
 * A `VectorPort` that also lists its documents, so that an application finds every document to
 * erase or re-index (ADR 0020, section 7). `limit` is an integer from 1 to 1,000, another value is
 * refused with `config_invalid` before any read; the cursor is opaque; the last page has none.
 * Every document present for the whole paging is listed exactly once, one deleted between two
 * pages is not listed and does not fail the paging, and the order is stable for unchanged
 * documents. `listableVectorPortContract` of `@lugos/testing/contracts` checks an adapter.
 */
export interface ListableVectorPort extends VectorPort {
    listDocuments(query: {
        readonly limit: number;
        readonly cursor?: string | undefined;
    }): Promise<{
        readonly items: readonly {
            readonly documentId: string;
            readonly fingerprint: string;
        }[];
        readonly cursor?: string;
    }>;
}
export type IndexOptions = {
    readonly embedder: EmbeddingPort;
    readonly vectors: VectorPort;
    readonly chunking: ChunkOptions;
    readonly documents: readonly SourceDocument[];
    readonly signal?: AbortSignal;
};
/** The ids of the documents that were indexed and of those left unchanged, in input order. */
export type IndexReport = {
    readonly indexed: readonly string[];
    readonly unchanged: readonly string[];
};
/**
 * Indexes `documents` one after another. Each chunk gets the id `${documentId}#${index}` and the
 * document's metadata plus its `headingPath`. Throws `LugosConfigError` for invalid chunk
 * options, and `LugosError` (`embedding_invalid`) when the embedder returns a wrong count.
 */
export declare function indexDocuments(options: IndexOptions): Promise<IndexReport>;
// runtime/retriever.d.ts
import type { EmbeddingPort, Filter, FilterClause, Tool, VectorPort } from '@lugos/core';
import { type Retrieval } from '../domain/filter.ts';
/** A filter, or a function of the run's `context` that returns one. */
export type MandatoryFilter<Context = unknown> = Filter | ((context: Context) => Filter);
export type RetrieverOptions<Context = unknown> = {
    readonly embedder: EmbeddingPort;
    readonly vectors: VectorPort;
    readonly mandatoryFilter: MandatoryFilter<Context>;
    /** The most passages a retrieval returns. */
    readonly topK: number;
    /** No default: calibrate it for the embedding model on out-of-corpus questions. */
    readonly minSimilarity?: number;
    /** The metadata keys copied to each passage's `source`; none by default. */
    readonly sourceKeys?: readonly string[];
};
/** `filter` adds clauses to the mandatory ones; `context` feeds a mandatory filter function. */
export type RetrieveOptions<Context = unknown> = {
    readonly filter?: Filter;
    readonly context?: Context;
    readonly signal?: AbortSignal;
};
export interface Retriever<Context = unknown> {
    retrieve(query: string, options?: RetrieveOptions<Context>): Promise<Retrieval>;
}
/**
 * A retriever: it embeds the query, queries `vectors` with the mandatory clauses followed by
 * `options.filter`, checks every hit against them again and keeps the passages (see `select`).
 * Throws `LugosConfigError` for an empty mandatory filter or clause, a `topK` that is not a
 * positive integer or a `minSimilarity` that is not a finite number; `retrieve` rejects with it
 * when a mandatory filter function returns an empty filter or has no `context`.
 */
export declare function retriever<Context = unknown>(options: RetrieverOptions<Context>): Retriever<Context>;
/** What the model sends to the retrieval tool: a query and an optional filter clause. */
export type RetrievalInput = {
    readonly query: string;
    readonly filter?: FilterClause;
};
/**
 * The retriever as a `read` tool for the model. Its result is the citation shape
 * `{ abstain, passages }`; the model's `filter` adds a clause to the mandatory ones and can never
 * replace them. A mandatory filter function that fails gives a `tool_failed` tool error.
 * `name` defaults to `search`.
 */
export declare function retrievalTool<Context = unknown>(retriever: Retriever<Context>, options?: {
    readonly name?: string;
    readonly description?: string;
}): Tool<RetrievalInput, Context>;
