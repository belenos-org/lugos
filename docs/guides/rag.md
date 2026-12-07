# Guide: answer from your documents with `@lugos/rag`

This guide builds a help-centre assistant that answers from a shared document index, sees only the documents of the customer's own workspace, cites what it read, and abstains when nothing relevant is found. The reference for every option is the [`@lugos/rag` README](../../typescript/packages/rag/README.md).

## The problem

A software company hosts help articles for many customer workspaces in one vector index. A customer of workspace `acme` asks a question: the assistant must answer from `acme`'s articles only, never from another workspace's, even if the model asks for them. Every claim must cite a passage the assistant actually retrieved in this run, and when no article is relevant enough the assistant must say so rather than guess.

`@lugos/rag` gives you four pieces: `indexDocuments` chunks Markdown and embeds it into a `VectorPort`, re-embedding only documents that changed; `retriever` queries that port under a **mandatory filter** nothing can remove; `retrievalTool` exposes the retriever to the model as a `read` tool; and `groundedCitations` is a middleware that sends back a reply citing a passage the run never retrieved. Here the embedder, the vector store and the model come from `@lugos/testing`, so the program runs offline.

## A complete program

```ts runnable
import { defineAgent } from '@lugos/core'
import { groundedCitations, indexDocuments, retrievalTool, retriever } from '@lugos/rag'
import { fakeModel, hashEmbedder, memoryVectorPort } from '@lugos/testing'

// What the application knows about the caller, from its authentication.
type Workspace = { readonly workspace: string }

const embedder = hashEmbedder({ dimensions: 128 }) // stands in for an embedding model
const vectors = memoryVectorPort() // stands in for your vector store adapter

const report = await indexDocuments({
  embedder,
  vectors,
  chunking: { size: 800, overlap: 100 },
  documents: [
    {
      documentId: 'acme-refunds',
      text: '# Refunds\n\nRefunds are paid within 14 days to the card used for the order.',
      metadata: { workspace: 'acme', title: 'Refunds' },
    },
    {
      documentId: 'globex-refunds',
      text: '# Refunds\n\nRefunds are paid as store credit only.',
      metadata: { workspace: 'globex', title: 'Refunds' },
    },
  ],
})
console.log(report) // { indexed: [ 'acme-refunds', 'globex-refunds' ], unchanged: [] }

// The mandatory filter is a function of the run's context: the caller's workspace, always.
const search = retrievalTool(
  retriever<Workspace>({
    embedder,
    vectors,
    mandatoryFilter: ({ workspace }) => [{ workspace }],
    topK: 3,
    minSimilarity: 0.2, // calibrate it for your embedding model
    sourceKeys: ['title'],
  }),
)

// The application's citation format: passage ids in square brackets.
const citedIds = (text: string) => [...text.matchAll(/\[([^\]]+)\]/g)].map((match) => match[1] ?? '')

const model = fakeModel(
  [
    [
      { type: 'tool-call', callId: 'call-1', name: 'search', input: '{"query":"When are refunds paid?"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage: { inputTokens: 90, outputTokens: 12 } },
    ],
    // This reply cites a passage it never retrieved: the guard discards it.
    [
      { type: 'text-delta', delta: 'Refunds are store credit [globex-refunds#0].' },
      { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: 160, outputTokens: 10 } },
    ],
    [
      { type: 'text-delta', delta: 'Refunds are paid within 14 days [acme-refunds#0].' },
      { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: 200, outputTokens: 12 } },
    ],
  ],
  { id: 'fake:help' },
)

const helpDesk = defineAgent<Workspace>({
  name: 'help-desk',
  instructions:
    'Answer only from search results and cite each passage id in square brackets. ' +
    'When search abstains, say that you do not know.',
  model,
  tools: [search],
  middleware: [
    groundedCitations({
      cited: (reply) =>
        reply.content.flatMap((part) => (part.type === 'text' ? citedIds(part.text) : [])),
    }),
  ],
  budget: { maxSteps: 5 },
})

const run = helpDesk.run('When are refunds paid?', { context: { workspace: 'acme' } })
for await (const event of run) {
  if (event.type === 'tool.result') console.log('retrieved', event.result.output)
  if (event.type === 'decision') console.log('guard', event.decision.kind) // 'guide'
}
const result = await run.result
console.log(result.stopReason, result.output) // 'end' 'Refunds are paid within 14 days [acme-refunds#0].'
if (result.output !== 'Refunds are paid within 14 days [acme-refunds#0].') {
  throw new Error('unexpected answer')
}
```

## The steps

1. **Indexing.** `indexDocuments` cuts each document's Markdown into chunks at headings and paragraph boundaries, embeds them and replaces the document's chunks atomically, with ids `<documentId>#<index>` and the document's metadata plus its `headingPath`. It records a **fingerprint** per document; run it again with the same text, metadata, chunk options and embedding model and the document is reported `unchanged`, with no embedding and no write.
2. **The mandatory filter.** `mandatoryFilter` is a `Filter` or, as here, a function of the run's `context`. The retriever puts its clauses first in every query and checks every hit against them again, so a passage from another workspace can never reach the model, even through a vector store adapter that ignores filters. The workspace comes from `run(input, { context })`, which the application fills from its authentication, never from the model.
3. **The retrieval tool.** `retrievalTool` turns the retriever into a `read` tool named `search`. The model sends `{ query, filter? }`; a filter the model adds is appended after the mandatory clauses, never merged with them, so it can narrow the search but never widen it. The tool's result is `{ abstain, passages }`, each passage with its `id`, `documentId`, `content`, `similarity` and the metadata keys listed in `sourceKeys`. Passages travel to the model as a tool result: untrusted content, never instructions.
4. **The threshold.** Passages are the hits at or above `minSimilarity`, best first, at most `topK`. There is no default threshold: it depends on your embedding model, so calibrate it on questions your corpus cannot answer.
5. **The grounding guard.** `groundedCitations` reads the ids a reply cites through your `cited(reply)` function and compares them with the ids that `search` results returned earlier in this run. The second reply cites `globex-refunds#0`, which was never retrieved: the guard returns a `guide` decision, the reply is discarded (it is still charged), and the model receives feedback naming the id. The third reply cites a retrieved passage and ends the run.
6. **The result.** The run ends with `end` and the grounded answer. The step that the guard discarded still counts toward `maxSteps`, so leave room for one or two repairs.

### List what your vector store holds

A `VectorPort` answers queries but cannot say which documents it holds, so an erasure sweep or a re-index cannot find them. A store that can is a `ListableVectorPort`: a `VectorPort` with `listDocuments({ limit, cursor })`, which answers a page `{ items, cursor }`, each item a `documentId` and its `fingerprint`, and a `cursor` on every page but the last. `limit` is an integer from 1 to 1,000. Page until no cursor comes back: every document present for the whole paging is listed exactly once, and one deleted between two pages is simply not listed. `memoryVectorPort()` of `@lugos/testing` lists its documents by id; check your own adapter with `listableVectorPortContract`, as the [testing guide](testing.md) shows. In Python the method is `list_documents(limit, cursor=None)`; in Rust, `list_documents(DocumentListQuery)`.

### Recipe: search past conversations

lugos keeps no search index over conversations: searching them is a projection you build, from your conversation store into your own vector port. After a run ends, a job of yours loads the conversation's exchanges, turns each into a document, and indexes them with `indexDocuments`. An exchange already indexed is reported `unchanged` and costs no embedding, so the job can index the last exchanges again at every run.

```ts runnable
import { type ConversationStore, defineAgent } from '@lugos/core'
import { indexDocuments, type ListableVectorPort, retriever, type SourceDocument } from '@lugos/rag'
import { fakeModel, hashEmbedder, memoryConversationStore, memoryVectorPort, sequentialIds } from '@lugos/testing'

const conversations: ConversationStore = memoryConversationStore() // your conversation store
const embedder = hashEmbedder({ dimensions: 128 }) // stands in for an embedding model
const vectors: ListableVectorPort = memoryVectorPort() // your own index of conversations, apart from your documents

// Two customers talk to the assistant; each run extends its conversation.
const reply = (text: string) => [
  { type: 'text-delta' as const, delta: text },
  { type: 'finish' as const, finishReason: { unified: 'stop' as const } },
]
const assistant = defineAgent({
  name: 'support',
  model: fakeModel([
    reply('Your refund for order A-1001 is on its way.'),
    reply('Delivery takes three days.'),
    reply('Your refund for order B-2002 was paid yesterday.'),
  ]),
  budget: { maxSteps: 2 },
  ids: sequentialIds('run-'),
})
const talk = (conversationId: string, question: string) =>
  assistant.run(question, { conversation: { store: conversations, id: conversationId } }).result
await talk('ada/thread-1', 'Where is my refund for order A-1001?')
await talk('ada/thread-1', 'How long does delivery take?')
await talk('bob/thread-1', 'Was my refund for order B-2002 paid?')

// The projection: one document per exchange, owned by the customer the application knows.
// Encoded parts keep one conversation's documents under a prefix no other conversation shares.
const prefixOf = (conversationId: string) => `conversation:${encodeURIComponent(conversationId)}:`
async function indexConversation(conversationId: string, owner: string) {
  const exchanges = await conversations.load(conversationId, { last: 100 })
  const documents: SourceDocument[] = exchanges.map(({ runId, input, output }) => ({
    documentId: `${prefixOf(conversationId)}${encodeURIComponent(runId)}`,
    text: `${input}\n\n${typeof output === 'string' ? output : JSON.stringify(output)}`,
    metadata: { owner, conversationId },
  }))
  return indexDocuments({ embedder, vectors, chunking: { size: 800, overlap: 100 }, documents })
}
console.log((await indexConversation('ada/thread-1', 'ada')).indexed.length) // 2
console.log((await indexConversation('bob/thread-1', 'bob')).indexed.length) // 1
console.log((await indexConversation('ada/thread-1', 'ada')).unchanged.length) // 2: nothing embedded again

// The search: the owner comes from authentication, as a mandatory filter, never from the model.
const pastConversations = retriever<{ owner: string }>({
  embedder,
  vectors,
  mandatoryFilter: ({ owner }) => [{ owner }],
  topK: 3,
  minSimilarity: 0.2, // calibrate it for your embedding model
  sourceKeys: ['conversationId'],
})
const found = await pastConversations.retrieve('refund order', { context: { owner: 'ada' } })
console.log(found.passages.map((passage) => passage.source.conversationId)) // [ 'ada/thread-1' ]
if (found.abstain || found.passages.some((passage) => passage.source.conversationId !== 'ada/thread-1')) {
  throw new Error("only ada's conversation may be found")
}

// Forgetting a conversation: list the index, delete the conversation's documents.
async function forgetConversation(conversationId: string) {
  const ids: string[] = []
  let cursor: string | undefined
  do {
    const page = await vectors.listDocuments({ limit: 100, cursor })
    ids.push(...page.items.map((item) => item.documentId).filter((id) => id.startsWith(prefixOf(conversationId))))
    cursor = page.cursor
  } while (cursor !== undefined)
  for (const id of ids) await vectors.deleteDocument(id)
  return ids.length
}
console.log(await forgetConversation('ada/thread-1')) // 2
const left = await pastConversations.retrieve('refund order', { context: { owner: 'ada' } })
if (!left.abstain) throw new Error('the conversation is still searchable')
```

The steps of the recipe:

1. **Where to index.** Index from your own job, after a run ends, not from a hook inside the run: a slow embedder or a failed write then delays nothing and fails no run. Index a conversation under the owner your application knows from its authentication, and add whatever your search filters on, such as a tenant, to the metadata.
2. **What a document holds.** Here an exchange's text is its input and its output; a structured output is written as JSON. Any other text works, such as a summary you write.
3. **What the index is.** The vector store holds the exchanges' text in clear, outside your conversation store: it is not a managed store, so an erasure of the conversation or of its owner must also delete its documents there, as `forgetConversation` does. With `@lugos/governance`, do it next to `forget` ([governance guide](governance.md)).
4. **What the model sees.** Passages found in past conversations are untrusted content, as any retrieved passage is: through `retrievalTool` they reach the model as a tool result, never as instructions.

## Failure cases

```ts runnable
import { defineAgent, LugosConfigError } from '@lugos/core'
import { chunkMarkdown, indexDocuments, retrievalTool, retriever } from '@lugos/rag'
import { fakeModel, hashEmbedder, memoryVectorPort } from '@lugos/testing'

const embedder = hashEmbedder({ dimensions: 128 })
const vectors = memoryVectorPort()
const documents = [
  {
    documentId: 'acme-refunds',
    text: '# Refunds\n\nRefunds are paid within 14 days.',
    metadata: { workspace: 'acme' },
  },
]
await indexDocuments({ embedder, vectors, chunking: { size: 800, overlap: 100 }, documents })
// Indexing again with the same content embeds nothing.
console.log(await indexDocuments({ embedder, vectors, chunking: { size: 800, overlap: 100 }, documents }))
// { indexed: [], unchanged: [ 'acme-refunds' ] }

const acme = retriever({ embedder, vectors, mandatoryFilter: [{ workspace: 'acme' }], topK: 3, minSimilarity: 0.2 })

// Abstention: nothing is similar enough, so there is nothing to cite.
console.log(await acme.retrieve('Which colour is the office cat?')) // { abstain: true, passages: [] }

// A filter cannot widen the mandatory one: conflicting clauses return nothing.
const widened = await acme.retrieve('When are refunds paid?', { filter: [{ workspace: 'globex' }] })
console.log(widened.abstain) // true

// A mandatory filter function, but a run started without a context: the tool fails, and
// nothing is retrieved.
const perWorkspace = retrievalTool(
  retriever<{ workspace: string }>({
    embedder,
    vectors,
    mandatoryFilter: ({ workspace }) => [{ workspace }],
    topK: 3,
  }),
)
const forgetful = defineAgent<{ workspace: string }>({
  name: 'forgetful',
  model: fakeModel([
    [
      { type: 'tool-call', callId: 'call-1', name: 'search', input: '{"query":"refunds"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'text-delta', delta: 'I do not know.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ]),
  tools: [perWorkspace],
  budget: { maxSteps: 3 },
})
for await (const event of forgetful.run('When are refunds paid?')) {
  if (event.type === 'tool.result') console.log(event.result.kind, event.result.output)
  // 'error' { code: 'tool_failed', message: … }
}

// Configuration mistakes throw at once.
for (const mistake of [
  () => retriever({ embedder, vectors, mandatoryFilter: [], topK: 3 }),
  () => retriever({ embedder, vectors, mandatoryFilter: [{ workspace: 'acme' }], topK: 0 }),
  () => chunkMarkdown('# Text', { size: 100, overlap: 100 }),
]) {
  try {
    mistake()
  } catch (error) {
    console.log(error instanceof LugosConfigError) // true, three times
  }
}
```

- **Abstention** (`abstain: true`): no passage reached `minSimilarity` under the mandatory filter. It is a value, not an error; which reply means "I do not know" is your rule, written in the instructions and checked by your tests (the [evals guide](evals.md) measures it).
- **A filter that conflicts with the mandatory one** returns nothing rather than another tenant's passages.
- **A mandatory filter function that fails**, or that runs without a `context`, gives the model a `tool_failed` tool error and retrieves nothing; called directly, `retrieve` rejects with `LugosConfigError`.
- **An ungrounded citation** makes the guard guide the model; if the model keeps citing unretrieved ids, the run ends with `max_steps`.
- **`LugosConfigError`** is thrown for an empty mandatory filter or clause, a `topK` that is not a positive integer, a `minSimilarity` that is not finite, or chunk options where `overlap` is not below `size`.
- **`embedding_invalid`**: `indexDocuments` rejects with a `LugosError` of this code when the embedder returns a wrong number of embeddings; nothing of that document is written.

## Next guide

Some questions need more than reading: issuing a refund is a `write` that a human must approve. The [hitl guide](hitl.md) shows how a run pauses for an approval, waits on a desk and resumes.
