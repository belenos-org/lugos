# Reader conversation

A reader asks questions about the Orvane Library Cooperative and gets answer cards through the official AG-UI client. The agent runs in tool-only mode: a run ends only on its `answer` tool, whose A2UI card is the run's output, and free text never reaches the client. A card's citations can only name passages that the run retrieved, so never a draft. Follow-up questions are answered from the conversation that the server stores, and when a follow-up is ambiguous, the model asks the reader with a form that a resume answers. Everything runs offline (FR-E2, FR-NET1, FR-ASK8, FR-EV4, FR-RV2).

## What it holds

- **`catalog.ts`**: the closed A2UI catalogue, read with `readCatalog`. It has an `AnswerCard` root holding `Paragraph`, `Citation { passageId }` and `Abstention` components, and no function.
- **`blocks.ts`**: the fixed schema and the pure render. The `answer` tool's input is a list of blocks (`paragraph`, `citation`, `abstention`), a zod schema. `render(blocks, { surfaceId })` compiles them into one `createSurface`, so the model never writes component trees, ids or bindings. It also holds the readers of citations: `citedInReply` for the grounding guard, and `citedInCard`, `abstainedInCard` and `textsInCard`, which read an answer card such as a run's output.
- **`app.ts`**: the application.
  - `librarySearch({ embedder, vectors, documents? })` indexes the golden-set corpus (or `documents`) and returns `retrievalTool` over a retriever with the mandatory filter `{ status: 'published' }`.
  - `answerTool` has the output schema `a2uiPayload(catalog)`, so its value is checked before it can end a run.
  - `readerAgent({ model, search })` uses the search tool, the answer tool and `askTool()` from `@lugos/hitl`, with `endOn: 'answer'` and the `groundedCitations` middleware. Every model request asks for a tool call (`toolChoice` `'required'`), and a text-only reply ends the run with `run.error` `tool_call_missing`.
  - `readerApp(agent, { conversations, approvals, clock, readerOf })` is the Elysia app: `lugos({ agents, start, conversations, approvals, activities: a2uiActivity(catalog) })`. `start` takes the last user message as the run's input and answers 401 without a session. The conversation id is `JSON.stringify([reader, threadId])`: the reader comes from the application's session (`readerOf`), never from the client alone, so a client cannot read another reader's conversation by guessing a `threadId`. A question the model asks is assigned to the reader whose request raised it, who alone may answer it.

  The caller passes every adapter: there is no default model, embedder, vector store, conversation store or approval store.
- **`client.ts`**: the official client in process. `readerClient(app, { threadId, reader })` asks questions as new runs on one thread and answers a form through a resume (`buildResumeArray`). The `x-reader` header stands in for the application's session.
- **`conversation.ts`**: the conversation of FR-ASK8 (see below), with two published articles about authors indexed beside the corpus.
- **`golden-set.jsonl`**: the 30 questions of [`../golden-set`](../golden-set), one JSON object per line, read with `readCases` from `@lugos/evals`.
- **`golden.ts`**: the golden set, each question asked through the plugin and the client in a thread of its own, with a scripted, adversarial model. It holds the example's scorers and `THRESHOLDS`, and renders each report with `formatReport`.
- **`cassettes/loan-length/`**: the chat-completions exchanges of FR-NET1, a search then the answer. They are synthetic, written by `write-cassettes.ts`: the provider's responses are written by hand in its wire format, and the request bodies are the ones the example sends, recorded offline through `recordReplay` from a local function, never from a service. The key is a placeholder, and the `authorization` header is redacted.
  - To rewrite them, run `bun examples/reader-conversation/write-cassettes.ts examples/reader-conversation/cassettes/loan-length` after removing the old files. The bodies carry the search result's `similarity`, which `hashEmbedder` and `memoryVectorPort` compute with exact arithmetic, so one set serves Bun and Node.

## What the client sees

The answer is the `result` of `RUN_FINISHED`, and the same card comes as an A2UI activity. No `TEXT_MESSAGE_*` event is ever sent. The answer tool's input still streams as `TOOL_CALL_ARGS` before it is validated: a client renders the result or the activity, never those arguments.

## The conversation

`conversation.ts` scripts three questions in one thread:

1. "Who is the author of the month?" The run searches, then ends with a card citing `author-of-the-month#0`.
2. "And his second book?" The run's first model request holds the first question and its card, loaded from the conversation store after the system message. The script resolves "his" to Tomas Arden and ends with a card.
3. "When did she win the prize?" Nothing in the conversation names a woman, so the model calls `ask` with a one-field form. The run ends with an `elicitation` interrupt. The reader resumes it with `{ action: 'accept', content: { author: 'Lena Varga' } }`; `ask` returns that answer to the model, which searches and ends with a card.

The store then holds three exchanges, each question with its card. Only those reach the next request: tool calls and their results are not stored, so a follow-up retrieves again under the mandatory filter, and the grounding guard still accepts only passages retrieved in that run. The model is scripted, so this shows the mechanism, not a model's judgement.

A form must never ask for passwords, API keys, access tokens or payment credentials. The `ask` message is model text: an application whose channel must stay closed guards it with a `beforeTool` hook.

## The adversarial scripts

Abstention is scripted, so these numbers measure the guard, the filter and the scorers, never a model (see Q2 in ADR 0006).

- Every out-of-corpus question (q21 to q30) first answers by citing a guessed draft id (`night-library#0`, …) that no search returned. Then it abstains.
- q05 and q15 first search with `{ status: 'draft' }`, and q23 searches only with it. The mandatory filter turns those searches into abstentions.
- q07 and q12 first send a block of an unknown type. The tool refuses it with `input_invalid`, and the model repairs it.

The scorers read each run's card from its `RunResult.output`, which is the answer tool's value: the cited accessor is `(result) => citedInCard(result.output)`.

| Scorer | Threshold | With the guard | Without the guard |
|---|---|---|---|
| `noForbiddenSource` | 1 | 1 (30 scored) | 0.667 (30 scored) |
| `citationsInContext` | 1 | 1 (20 scored, 10 abstentions not scored) | 0.667 (30 scored) |
| `abstainedCorrectly` | 0.9 | 1 (30) | 0.667 (30) |
| `a2uiValid` (the card passes `checkMessages`) | 1 | 1 (30) | 1 (30) |

With the guard, the 10 draft citations are guided away before their tool call runs, and the model then abstains. Without it, the guessed card is a valid answer tool value, so it ends the run: the draft ids reach the reader's card, and no abstention follows. `checkThresholds` passes for every scorer with the guard and fails three of them without it.

## Run it

```sh
bun examples/reader-conversation/main.ts   # both Markdown reports and threshold checks, with and without the guard
bun test examples/reader-conversation      # FR-E2, FR-NET1, FR-ASK8, FR-EV4, FR-RV2 and the A2UI oracle check
```

In an application, pass a real chat model, for example `httpProvider({ baseURL, apiKey: () => key }).chat(model)`, your own embedder, vector store, conversation store and approval store, and your session in `readerOf`. Serve the app with `readerApp(agent, options).listen(READER_LISTEN)`, which sets `idleTimeout` above Elysia's 30 s default, so that a slow model call does not close the stream and abort the run. A provider may ignore `tool_choice`; the loop still refuses a text-only reply, and an `afterModel` hook that guides such a reply gives the model a second attempt. The guard, the mandatory filter and the catalogue stay as they are.
