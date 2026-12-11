# @lugos/context

> **Status: pre-alpha, not on npm yet: it is published with the next release.** Milestone M13: `compaction` keeps a long run inside the model's context window by replacing its oldest steps with your own summarizer's summary, `toolSelection` offers the model only the tools a step needs, with your own selection rule, and `redaction` replaces what must not leave the process in each model request, with your own redaction function. Each is a middleware over the core's `prepareModel` hook: it rewrites the request a model call sends, never the run's transcript. M20: images and files (ADR 0025) weigh `mediaTokens` each in compaction's trigger, and redaction walks the text of tool content.

**Guide:** [Compacting, selecting tools and redacting model requests](https://github.com/belenos-org/lugos/blob/main/docs/guides/context.md), a task-oriented walk-through with a complete program.

**Usage tests:** [`test/usage/`](https://github.com/belenos-org/lugos/tree/main/typescript/packages/context/test/usage), one complete, runnable program per task (keep a long run inside the context window, offer only the tools a step needs, redact what a model call sends), each run offline in CI.

## Purpose

Controls what each model call sends, without forking the agent loop ([ADR 0016](../../../docs/decisions/0016-request-hook-and-context-control.md), sections 7 to 9). Each helper returns a `Middleware` whose `prepareModel` hook receives the planned request, its messages and tools, and returns the one to send.

- **A view, never stored.** The run's transcript, its run state, the save points, the conversation store, the events and `RunResult` keep the untransformed request; only the model receives the rewritten one.
- **Mechanisms, not policies.** lugos ships no threshold, tokenizer, summary prompt, detector, pattern, selection rule or ranking: the trigger, the summarizer, the redaction function and the selection rule are yours.
- **The core checks what is sent.** A hook cannot change the system messages or offer a tool the agent lacks (`request_invalid`), and a tool hidden at a step is refused if the model calls it (`tool_not_offered`).
- **Depends on `@lugos/core` only.** A rule that ranks tools with embeddings calls your own port inside `select`.

## Install

Not on npm yet: it is published with the next release. Until then, use it from a clone of the repository, where the Bun workspace links `@lugos/context` and the packages it depends on:

```sh
git clone https://github.com/belenos-org/lugos
cd lugos
bun install
bun run build
```

## Minimal example

The redaction function replaces e-mail addresses; the model receives the user's question without the address, while the run keeps it.

```ts runnable
import { redaction } from '@lugos/context'
import { defineAgent } from '@lugos/core'
import { fakeModel } from '@lugos/testing'

const model = fakeModel([
  [
    { type: 'text-delta', delta: 'Your account is active.' },
    { type: 'finish', finishReason: { unified: 'stop' } },
  ],
])
const hideEmails = (text: string) => text.replaceAll(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
const agent = defineAgent({
  name: 'support',
  model,
  middleware: [redaction(hideEmails)],
  budget: { maxSteps: 1 },
})
const result = await agent.run('I am ada@example.org, is my account active?').result
if (result.output !== 'Your account is active.') throw new Error('no answer')
if (JSON.stringify(model.requests[0]?.messages).includes('ada@example.org')) {
  throw new Error('the address reached the model')
}
```

## API surface

### `compaction(options): Middleware`

A middleware whose `prepareModel` replaces the oldest steps of the planned messages with a summary, once your trigger holds. `options` is a `CompactionOptions`:

| Option | Default | Meaning |
|---|---|---|
| `trigger(view)` | required | Whether to compact this model call. `view` holds the planned `messages`, `requestBytes` (the UTF-8 bytes of the planned messages and tools as JSON, an upper bound on tokens for text, with each image or file part counted as `mediaTokens` instead of its base64 `data`, as the core's input bound does) and the run's `usage` so far. Evaluated at each step on the untransformed transcript. |
| `summarize(head, ctx)` | required | Your summarizer: returns `{ text, usage? }` for the messages it replaces. `ctx` is the hook context of the step: its `runId`, `step`, `context` and the run's `signal`. The memo key holds neither the run nor its context, so a summarizer whose key, model or redaction depends on the tenant needs one memo, or one `namespace`, per tenant. |
| `keepSteps` | required | The most recent steps kept verbatim, an integer ≥ 1 |
| `chunkSteps` | required | The cut moves by whole chunks of this many steps, an integer ≥ 1 |
| `memo` | required | Your `CompactionMemo`: `get(key)` and `set(key, text)`, which a `Map` fits |
| `namespace` | none | Part of the memo key, for two compactions sharing one memo |
| `onUsage(usage, ctx)` | none | Receives the summarizer's `usage`, with the hook context of the step |
| `mediaTokens` | `MEDIA_TOKENS` (2,000) | What each image or file part counts in `requestBytes`: give it the agent's `budget.mediaTokens`, so that both count alike. An estimate: an image can cost more, a long PDF much more |

- **Steps and the cut.** A step, here, is an assistant message with the messages that follow it up to the next one, so a tool call and its results are never separated. With `S` such steps in the planned messages, the head holds the first `floor((S − keepSteps) / chunkSteps) × chunkSteps` of them and every message before them but the system message; when that number is 0 the request is unchanged. The cut moves only when `S` crosses a multiple of `chunkSteps`, so between two moves the request prefix, and the provider's cached prefix, stay the same.
- **The request sent** is `[system, summary, …tail]`, the summary a user message holding exactly your summarizer's text: it is derived from untrusted content, so it never goes in the system role. lugos adds no wording of its own.
- **Memoised.** The memo key is the SHA-256 of the namespace and the head. A hit calls neither `summarize` nor `onUsage`. The memo's store, lifetime and scope (per agent, per tenant, remote) are yours.
- **Provider data is removed from the tail.** A provider's reasoning record is bound to the messages it followed, which the summary replaced; every provider-data part of the kept steps is left out of the request.
- `keepSteps` or `chunkSteps` not an integer ≥ 1, or a missing `trigger`, `summarize` or `memo`, throw `LugosConfigError`.

### `CompactionOptions`, `CompactionMemo`

The types of `compaction`'s options and of your memo.

### `redaction(redact): Middleware`

A middleware whose `prepareModel` applies `redact` to the messages of each model request. Put it **last** in `middleware`, so that it also covers what earlier hooks add.

### `redactMessages(messages, redact): Message[]`

The same walk as a pure function, for the input of your own model call, such as a summarizer's.

### `Redact`, `RedactWhere`

`type Redact = (text: string, where: RedactWhere) => string`, where `where` is `'user'`, `'assistant'`, `'tool.arguments'` or `'tool.result'`. The function is yours and synchronous. `@lugos/otel`'s `tracedAgent` takes the same shape as its `redact` option, so one function redacts model requests and recorded spans alike.

| Content | `where` | How it is walked |
|---|---|---|
| Each text of a user message | `'user'` | One text |
| Each text of an assistant message | `'assistant'` | One text |
| Each tool call's input | `'tool.arguments'` | Parsed, each string leaf redacted, serialized again; an input that is not JSON is one text |
| Each tool result's `output` | `'tool.result'` | Each string leaf |
| Each text part of tool content | `'tool.result'` | One text |

A string leaf is redacted; an object key, a number, a boolean or `null` never is. Image and file parts pass unchanged: a function on text cannot scrub an image or a PDF, so drop or replace them in a `prepareModel` hook of your own when they must not leave the process. System messages (your own instructions), provider data (sent back unchanged) and tool specs are never touched.

### `toolSelection(options): Middleware`

A middleware whose `prepareModel` offers, at each step, only the tools you name. `options` is a `ToolSelectionOptions`:

| Option | Default | Meaning |
|---|---|---|
| `select(ctx, tools)` | required | Returns the names to offer at this step, or a promise of them. `ctx` is the hook context (`runId`, `step`, `messages`, `usage`, `context`, `signal`), `tools` the planned tools. Names not in the request are ignored. |
| `always` | `[]` | Names offered at every step, whatever `select` returns |
| `endOn` | none | The agent's end tool, offered at every step. Give it the agent's own `endOn`: the hook cannot see it. A tool named by the agent's `toolChoice` goes in `always`. |

The agent's order of the tools is kept. A tool hidden at a step that the model calls anyway gets an error result coded `tool_not_offered`, never runs, and the run goes on.

## What to know before using it

- **The summarizer's usage is not the run's.** The run's budget, `RunResult.usage` and traces do not count it: `onUsage` hands it to you, with the run id and the step, and a limit on it is your summarizer's own (a budget of its own, or a rate limiter).
- **The run's input is summarised with the head.** Ask your summarizer to keep the task verbatim when you need it.
- **Images in the head survive only through the summary.** `summarize` receives the head with its image and file parts, and the summary is text: what the model saw in them is kept only as far as your summarizer describes it.
- **A summarizer that throws fails the run** with its error. Catch inside `summarize` to degrade instead.
- **Use a monotone trigger.** The transcript only grows, so a trigger on its size stays true once true; a trigger that flips changes the request prefix and costs cache.
- **Compaction costs reasoning and cache.** The kept steps lose their reasoning records, and each move of the cut changes the request prefix: cut in chunks. A provider mode that requires every continuation of a tool loop to start with a reasoning block (the Messages API's legacy manual thinking mode) refuses a compacted request: do not combine the two.
- **Two compactions, one memo.** Give each its own `namespace`, or one memo each. After a resume in another process a cold memo summarises again; the summary may differ, which costs a cache miss, not correctness.
- **Server-side compaction is not supported.** A provider's own context editing, or a `truncation` field, passes through the model's `body` option.

- **Redacting a request is not redacting storage.** The transcript, the run store, the conversation store and the events streamed to clients keep the raw content, and streamed model output toward a client is not redacted. A summarizer receives raw content unless you pass its input through `redactMessages`.
- **Redact from the first request.** Adding, removing or changing a redaction in the middle of a run changes earlier messages, which invalidates the provider's prompt cache and any reasoning record bound to them.
- **No detector is complete.** What counts as personal data or a secret depends on your jurisdiction, language and domain; lugos ships no pattern.
- **Selection is not an authorization boundary across a recovery.** The offered names are not saved: after a durable run is recovered from a `reply` save point, every tool of the agent is accepted for that step's calls. A caller who narrows tools per tenant or by effect also denies those calls in a `beforeTool` hook.
- **Changing the tool list costs cache.** The tool list leads the provider's cached prefix, and on providers that bind reasoning records to their prefix, changing it invalidates the reasoning already in the transcript. A selection made once and kept for the run avoids both.
- **A request with no tool.** Some providers refuse a request with no tool while its history holds tool calls; a `select` that returns nothing, with no `endOn` and no `always` name, is your risk.

## Non-goals

- No threshold, tokenizer or summary prompt; no persisted compaction (the run's transcript stays whole).

- No detector, pattern or redaction mode; no asynchronous redaction (run a detector behind a network call before the run, or in a `prepareModel` hook of your own).
- No redaction of stores, of the event stream or of streamed output.
- No selection rule, ranking or embedding: `select` is yours.
- No clock, timer, randomness, network call or telemetry of its own.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
