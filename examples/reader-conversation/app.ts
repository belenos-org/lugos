// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The reader conversation: an Elysia app serving one agent over AG-UI. The agent searches the
// published articles of the golden-set corpus, then shows its answer as A2UI blocks; the
// grounding guard refuses any citation of a passage this run did not retrieve. Every adapter
// (model, embedder, vector store) is the caller's: this file makes no network call of its own.
import { a2uiActivity, a2uiPayload } from '@lugos/a2ui'
import type { AguiMessage } from '@lugos/ag-ui'
import {
  type Agent,
  type AgentConfig,
  defineAgent,
  type EmbeddingPort,
  type ModelPort,
  type Tool,
  type VectorPort,
} from '@lugos/core'
import { lugos } from '@lugos/elysia'
import { groundedCitations, indexDocuments, retrievalTool, retriever } from '@lugos/rag'
import { defineTool } from '@lugos/tools'
import { Elysia } from 'elysia'
import { articles } from '../golden-set/corpus.ts'
import { CHUNKING, MIN_SIMILARITY } from '../golden-set/run.ts'
import { ANSWER_TOOL, answerInput, citedInReply, render } from './blocks.ts'
import { catalog } from './catalog.ts'

/** The retrieval tool's name, which the grounding guard reads results from. */
export const SEARCH_TOOL = 'search'

/**
 * Indexes the corpus into `vectors` and returns the search tool. Its mandatory filter
 * `{ status: 'published' }` keeps drafts out of every result, whatever filter the model adds.
 */
export async function librarySearch(adapters: {
  readonly embedder: EmbeddingPort
  readonly vectors: VectorPort
}): Promise<Tool> {
  const { embedder, vectors } = adapters
  await indexDocuments({ embedder, vectors, chunking: CHUNKING, documents: articles })
  return retrievalTool(
    retriever({
      embedder,
      vectors,
      mandatoryFilter: [{ status: 'published' }],
      topK: 3,
      minSimilarity: MIN_SIMILARITY,
      sourceKeys: ['title'],
    }),
    { name: SEARCH_TOOL },
  )
}

/** Shows the answer: the model fills blocks, the pure `render` builds the surface. */
export const answerTool = defineTool({
  name: ANSWER_TOOL,
  description:
    'Shows the answer to the reader: paragraphs, then one citation block per passage used, by its id. When the passages do not answer the question, one abstention block only.',
  input: answerInput,
  output: a2uiPayload(catalog),
  effect: 'read',
  execute: ({ blocks }, { callId }) => render(blocks, { surfaceId: `answer-${callId}` }),
})

export const INSTRUCTIONS =
  'Search the published articles first. Then call the answer tool once: paragraphs that answer from the passages, and a citation block for each passage you used. When the passages do not answer the question, send one abstention block. Then end with a short sentence.'

/**
 * The reader agent. `grounded: false` drops the grounding guard; it exists only to show, in the
 * example's test, what the guard prevents.
 */
export function readerAgent(
  options: {
    readonly model: ModelPort
    readonly search: Tool
    readonly grounded?: boolean
  } & Partial<Pick<AgentConfig, 'clock' | 'ids'>>,
): Agent<unknown, string> {
  const { model, search, grounded = true, ...rest } = options
  return defineAgent({
    name: 'reader',
    instructions: INSTRUCTIONS,
    model,
    tools: [search, answerTool],
    middleware: grounded ? [groundedCitations({ cited: citedInReply, tool: SEARCH_TOOL })] : [],
    budget: { maxSteps: 6 },
    ...rest,
  })
}

/** The text of the last user message: one AG-UI run answers one question (ADR 0006, section 10). */
function lastUserText(messages: readonly AguiMessage[]): string | undefined {
  const last = messages.findLast((message) => message.role === 'user')
  return typeof last?.content === 'string' && last.content.trim() !== '' ? last.content : undefined
}

/**
 * The Elysia app: `POST /agents/reader/runs` over AG-UI, each valid answer surface sent to the
 * client as an A2UI activity.
 */
export function readerApp(agent: Agent<unknown>) {
  return new Elysia().use(
    lugos({
      agents: { reader: agent },
      start: ({ body }) => {
        const input = lastUserText(body.messages)
        return input === undefined
          ? new Response('A user question is required.', { status: 400 })
          : { input }
      },
      activities: a2uiActivity(catalog),
    }),
  )
}
