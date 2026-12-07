// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The retriever and the retrieval tool (ADR 0004, section 3). The mandatory filter fails
// closed: an empty one throws at construction or, from the run's context, fails the tool call.
import type { EmbeddingPort, Filter, FilterClause, Tool, VectorPort } from '@lugos/core'
import { LugosConfigError, LugosError, toolError } from '@lugos/core'
import { checkMandatory, combine, type Retrieval, select } from '../domain/filter.ts'

/** A filter, or a function of the run's `context` that returns one. */
export type MandatoryFilter<Context = unknown> = Filter | ((context: Context) => Filter)

export type RetrieverOptions<Context = unknown> = {
  readonly embedder: EmbeddingPort
  readonly vectors: VectorPort
  readonly mandatoryFilter: MandatoryFilter<Context>
  /** The most passages a retrieval returns. */
  readonly topK: number
  /** No default: calibrate it for the embedding model on out-of-corpus questions. */
  readonly minSimilarity?: number
  /** The metadata keys copied to each passage's `source`; none by default. */
  readonly sourceKeys?: readonly string[]
}

/** `filter` adds clauses to the mandatory ones; `context` feeds a mandatory filter function. */
export type RetrieveOptions<Context = unknown> = {
  readonly filter?: Filter
  readonly context?: Context
  readonly signal?: AbortSignal
}

export interface Retriever<Context = unknown> {
  retrieve(query: string, options?: RetrieveOptions<Context>): Promise<Retrieval>
}

/**
 * A retriever: it embeds the query, queries `vectors` with the mandatory clauses followed by
 * `options.filter`, checks every hit against them again and keeps the passages (see `select`).
 * Throws `LugosConfigError` for an empty mandatory filter or clause, a `topK` that is not a
 * positive integer or a `minSimilarity` that is not a finite number; `retrieve` rejects with it
 * when a mandatory filter function returns an empty filter or has no `context`.
 */
export function retriever<Context = unknown>(
  options: RetrieverOptions<Context>,
): Retriever<Context> {
  const { embedder, vectors, mandatoryFilter, topK, minSimilarity, sourceKeys = [] } = options
  if (!Number.isInteger(topK) || topK < 1) {
    throw new LugosConfigError(`topK must be a positive integer, not ${topK}`)
  }
  if (minSimilarity !== undefined && !Number.isFinite(minSimilarity)) {
    throw new LugosConfigError(`minSimilarity must be a finite number, not ${minSimilarity}`)
  }
  let mandatory: (context: Context | undefined) => Filter
  if (typeof mandatoryFilter === 'function') {
    mandatory = (context) => {
      if (context === undefined) {
        throw new LugosConfigError('the mandatory filter function needs the run context')
      }
      return checkMandatory(mandatoryFilter(context))
    }
  } else {
    const fixed = checkMandatory(mandatoryFilter)
    mandatory = () => fixed
  }
  return {
    async retrieve(query, { filter = [], context, signal } = {}) {
      const clauses = combine(mandatory(context), filter)
      const request = { values: [query], signal: signal ?? new AbortController().signal }
      const [vector] = (await embedder.embed(request)).embeddings
      if (vector === undefined) {
        throw new LugosError('embedding_invalid', `${embedder.id} returned no embedding`)
      }
      const hits = await vectors.query({ vector, topK, filter: clauses })
      return select(hits, clauses, { topK, minSimilarity, sourceKeys })
    },
  }
}

/** What the model sends to the retrieval tool: a query and an optional filter clause. */
export type RetrievalInput = { readonly query: string; readonly filter?: FilterClause }

type Validator = NonNullable<Tool<RetrievalInput>['validate']>

const isObject = (value: unknown): value is { readonly [key: string]: unknown } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isClause = (value: unknown): value is FilterClause =>
  isObject(value) &&
  Object.values(value).every(
    (entry) => entry === null || ['string', 'number', 'boolean'].includes(typeof entry),
  )

function readInput(value: unknown): RetrievalInput | undefined {
  if (!isObject(value) || typeof value.query !== 'string') return undefined
  if (Object.keys(value).some((key) => key !== 'query' && key !== 'filter')) return undefined
  const { query, filter } = value
  if (filter === undefined) return { query }
  return isClause(filter) ? { query, filter } : undefined
}

const validate: Validator = {
  '~standard': {
    version: 1,
    vendor: 'lugos',
    validate(value) {
      const input = readInput(value)
      return input === undefined
        ? {
            issues: [
              {
                message:
                  'expected { query: string, filter?: { key: string | number | boolean | null } }',
              },
            ],
          }
        : { value: input }
    },
  },
}

/**
 * The retriever as a `read` tool for the model. Its result is the citation shape
 * `{ abstain, passages }`; the model's `filter` adds a clause to the mandatory ones and can never
 * replace them. A mandatory filter function that fails gives a `tool_failed` tool error.
 * `name` defaults to `search`.
 */
export function retrievalTool<Context = unknown>(
  retriever: Retriever<Context>,
  options: { readonly name?: string; readonly description?: string } = {},
): Tool<RetrievalInput, Context> {
  return {
    name: options.name ?? 'search',
    description:
      options.description ??
      'Searches the indexed documents. Returns passages to answer from and cite by id, or abstain: true when nothing relevant enough was found.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to search for.' },
        filter: {
          type: 'object',
          description: 'Optional metadata values every passage must have.',
          additionalProperties: { type: ['string', 'number', 'boolean', 'null'] },
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
    validate,
    effect: 'read',
    async execute({ query, filter }, { context, signal }) {
      try {
        const extra = filter === undefined ? [] : [filter]
        return await retriever.retrieve(query, { filter: extra, context, signal })
      } catch (error) {
        if (error instanceof LugosConfigError) return toolError('tool_failed', error.message)
        throw error
      }
    },
  }
}
