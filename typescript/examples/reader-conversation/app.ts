// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The reader conversation: an Elysia app serving one agent over AG-UI. The agent searches the
// published articles of the golden-set corpus, then answers in tool-only mode: the run ends on
// its `answer` tool, whose A2UI card is the run's output, and free text never reaches a client.
// The grounding guard refuses any citation of a passage this run did not retrieve. Follow-ups
// read the conversation that the server stores; an ambiguous one makes the model ask the reader
// with a form, answered through a resume. Every adapter (model, embedder, vector store,
// conversation and approval stores, clock, session) is the caller's: this file makes no network
// call of its own.
import { a2uiActivity, a2uiPayload } from '@lugos/a2ui'
import type { AguiMessage } from '@lugos/ag-ui'
import {
  type Agent,
  type AgentConfig,
  type ApprovalStore,
  type Clock,
  type ConversationStore,
  defineAgent,
  type EmbeddingPort,
  type JsonValue,
  type ModelPort,
  type Tool,
  type VectorPort,
} from '@lugos/core'
import { lugos } from '@lugos/elysia'
import { askTool, createApprovals } from '@lugos/hitl'
import type { SourceDocument } from '@lugos/rag'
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
  /** The articles to index; the golden-set corpus by default. */
  readonly documents?: readonly SourceDocument[]
}): Promise<Tool> {
  const { embedder, vectors, documents = articles } = adapters
  await indexDocuments({ embedder, vectors, chunking: CHUNKING, documents })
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

/** The name of the tool that asks the reader with a form. */
export const ASK_TOOL = 'ask'

export const INSTRUCTIONS =
  'Search the published articles first. Then call the answer tool: paragraphs that answer from the passages, and a citation block for each passage you used. When the passages do not answer the question, send one abstention block. The conversation so far tells you what a follow-up question refers to; when it does not, call the ask tool with a short form instead of guessing.'

/**
 * The reader agent, in tool-only mode: `endOn: 'answer'`, so the run ends with the answer
 * tool's card as its output, every model request asks for a tool call, and text is never
 * emitted. `grounded: false` drops the grounding guard; it exists only to show, in the
 * example's test, what the guard prevents.
 */
export function readerAgent(
  options: {
    readonly model: ModelPort
    readonly search: Tool
    readonly grounded?: boolean
  } & Partial<Pick<AgentConfig, 'clock' | 'ids'>>,
): Agent<unknown, JsonValue> {
  const { model, search, grounded = true, ...rest } = options
  return defineAgent({
    name: 'reader',
    instructions: INSTRUCTIONS,
    model,
    tools: [search, answerTool, askTool({ name: ASK_TOOL })],
    endOn: ANSWER_TOOL,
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

/** How long a reader has to answer a question the model asked: one day. */
export const ANSWER_TTL_MS = 86_400_000

/** What the reader app needs besides its agent: the caller's stores, clock and session. */
export type ReaderAppOptions = {
  /** Where conversations are kept, for example `memoryConversationStore()`. */
  readonly conversations: ConversationStore
  /** Where the questions the model asks wait for their answer, for example `memoryApprovalStore()`. */
  readonly approvals: ApprovalStore
  readonly clock: Clock
  /** The application's session: the reader who sends `request`, or undefined when unknown. */
  readonly readerOf: (request: Request) => string | undefined
}

/**
 * The Elysia app: `POST /agents/reader/runs` over AG-UI, each valid answer card also sent to the
 * client as an A2UI activity. A new run reads only the last user message; its conversation is
 * keyed by the reader and the thread, never by the client's `threadId` alone. A question the
 * model asks is assigned to the reader who asked, who alone answers it, by a resume.
 */
export function readerApp(agent: Agent<unknown>, options: ReaderAppOptions) {
  const { conversations, approvals, clock, readerOf } = options
  return new Elysia().use(
    lugos({
      agents: { reader: agent },
      start: ({ request, body, resuming }) => {
        if (resuming) return {}
        const reader = readerOf(request)
        if (reader === undefined) return new Response(null, { status: 401 })
        const input = lastUserText(body.messages)
        return input === undefined
          ? new Response('A user question is required.', { status: 400 })
          : { input, conversationId: JSON.stringify([reader, body.threadId]) }
      },
      conversations,
      approvals: {
        desk: createApprovals({ store: approvals, clock }),
        actor: (request) => readerOf(request) ?? new Response(null, { status: 401 }),
        // The agent raises no request but the model's questions, each bound to its asker.
        canAnswer: (actor, record) => record.assignees.includes(actor),
        assign: (_interrupts, { actor }) => ({ assignees: [actor], ttlMs: ANSWER_TTL_MS }),
      },
      activities: a2uiActivity(catalog),
    }),
  )
}

/**
 * The `listen` options of a deployed reader app: `readerApp(agent, options).listen(READER_LISTEN)`.
 * Elysia's Bun adapter closes a connection idle for 30 s (`Bun.serve`'s own default is 10 s), and a
 * run's stream is silent while a model call or a tool call runs, so the close would abort the run.
 * `idleTimeout` is in seconds: 255 is Bun's maximum, and 0 turns the timeout off.
 */
export const READER_LISTEN = { port: 3000, idleTimeout: 255 }
