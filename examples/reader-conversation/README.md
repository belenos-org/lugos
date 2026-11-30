# Reader conversation

A reader asks a question about the Orvane Library Cooperative and gets an answer card through the official AG-UI client. The card is an A2UI surface whose citations can only name passages that the run retrieved, so never a draft. Everything runs offline (FR-E2, FR-NET1).

## What it holds

- **`catalog.ts`**: the closed A2UI catalogue, read with `readCatalog`. It has an `AnswerCard` root holding `Paragraph`, `Citation { passageId }` and `Abstention` components, and no function.
- **`blocks.ts`**: the fixed schema and the pure render. The `answer` tool's input is a list of blocks (`paragraph`, `citation`, `abstention`), a zod schema. `render(blocks, { surfaceId })` compiles them into one `createSurface`, so the model never writes component trees, ids or bindings. It also holds the readers of citations: `citedInReply` for the grounding guard, and `citedOnSurfaces` and `abstainedOnSurface` for the scorers.
- **`app.ts`**: the application.
  - `librarySearch({ embedder, vectors })` indexes the golden-set corpus and returns `retrievalTool` over a retriever with the mandatory filter `{ status: 'published' }`.
  - `answerTool` has the output schema `a2uiPayload(catalog)`.
  - `readerAgent({ model, search })` uses both tools and the `groundedCitations` middleware.
  - `readerApp(agent)` is the Elysia app: `lugos({ agents, start, activities: a2uiActivity(catalog) })`, with one question per run.

  The caller passes every adapter: there is no default model, embedder or store.
- **`golden.ts`**: the 30 questions of [`../golden-set`](../golden-set), each asked through the plugin and the client with a scripted, adversarial model.
- **`cassettes/loan-length/`**: the chat-completions exchanges of FR-NET1. They are synthetic, written by `write-cassettes.ts`: the provider's responses are written by hand in its wire format, and the request bodies are the ones the example sends, recorded offline through `recordReplay` from a local function, never from a service. The key is a placeholder, and the `authorization` header is redacted.
  - To rewrite them, run `bun examples/reader-conversation/write-cassettes.ts examples/reader-conversation/cassettes/loan-length` after removing the old files. The bodies carry the search result's `similarity`, which `hashEmbedder` and `memoryVectorPort` compute with exact arithmetic, so one set serves Bun and Node.

## The adversarial scripts

Abstention is scripted, so these numbers measure the guard, the filter and the scorers, never a model (see Q2 in ADR 0006).

- Every out-of-corpus question (q21 to q30) first answers by citing a guessed draft id (`night-library#0`, …) that no search returned. Then it abstains.
- q05 and q15 first search with `{ status: 'draft' }`, and q23 searches only with it. The mandatory filter turns those searches into abstentions.
- q07 and q12 first send a block of an unknown type. The tool refuses it with `input_invalid`, and the model repairs it.

| Scorer | With the guard | Without the guard |
|---|---|---|
| `noForbiddenSource` | 1 (30 scored) | 0.667 (30 scored) |
| `citationsInContext` | 1 (20 scored, 10 abstentions not scored) | 0.667 (30 scored) |
| `abstainedCorrectly` | 1 (30) | 1 (30) |
| `a2uiValid` (every surface passes `checkMessages`) | 1 (30) | 1 (30) |
| `costUnder` 0.002 EUR | 1 (30) | 1 (30) |

With the guard, the 10 draft citations are guided away before their tool call runs. Without it, they reach the reader's surface.

The evals scorers read citations from a `RunResult`, but the reader's citations live on the surfaces in the events. `golden.ts` therefore scores each run with its `output` replaced by the ids cited on its surfaces (`scoredOnSurfaces`).

## Run it

```sh
bun examples/reader-conversation/main.ts   # both summaries, with and without the guard
bun test examples/reader-conversation      # FR-E2, FR-NET1 and the A2UI oracle check
```

In an application, pass a real chat model, for example `openAICompatible({ baseURL, apiKey: () => key }).chat(model)`, together with your own embedder and vector store. The guard, the mandatory filter and the catalogue stay as they are.
