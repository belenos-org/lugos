# @lugos/context

> **Status: pre-alpha, not published.** Milestone M13: `toolSelection` offers the model only the tools a step needs, with your own selection rule, and `redaction` replaces what must not leave the process in each model request, with your own redaction function. Each is a middleware over the core's `prepareModel` hook: it rewrites the request a model call sends, never the run's transcript.

**Guide:** [Selecting tools and redacting model requests](https://github.com/belenos-org/lugos/blob/main/docs/guides/context.md), a task-oriented walk-through with a complete program.

**Usage tests:** [`test/usage/`](https://github.com/belenos-org/lugos/tree/main/packages/context/test/usage), one complete, runnable program per task (offer only the tools a step needs, redact what a model call sends), each run offline in CI.

## Purpose

Controls what each model call sends, without forking the agent loop ([ADR 0016](../../docs/decisions/0016-request-hook-and-context-control.md), sections 8 and 9). Each helper returns a `Middleware` whose `prepareModel` hook receives the planned request, its messages and tools, and returns the one to send.

- **A view, never stored.** The run's transcript, its run state, the save points, the conversation store, the events and `RunResult` keep the untransformed request; only the model receives the rewritten one.
- **Mechanisms, not policies.** lugos ships no detector, pattern, selection rule or ranking: the redaction function and the selection rule are yours.
- **The core checks what is sent.** A hook cannot change the system messages or offer a tool the agent lacks (`request_invalid`), and a tool hidden at a step is refused if the model calls it (`tool_not_offered`).
- **Depends on `@lugos/core` only.** A rule that ranks tools with embeddings calls your own port inside `select`.

## Install

Not published yet. Once it is published:

```sh
bun add @lugos/context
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

### `redaction(redact): Middleware`

A middleware whose `prepareModel` applies `redact` to the messages of each model request. Put it **last** in `middleware`, so that it also covers what earlier hooks add.

### `redactMessages(messages, redact): Message[]`

The same walk as a pure function, for the input of your own model call, such as a summarizer's.

### `Redact`, `RedactWhere`

`type Redact = (text: string, where: RedactWhere) => string`, where `where` is `'user'`, `'assistant'`, `'tool.arguments'` or `'tool.result'`. The function is yours and synchronous.

| Content | `where` | How it is walked |
|---|---|---|
| Each text of a user message | `'user'` | One text |
| Each text of an assistant message | `'assistant'` | One text |
| Each tool call's input | `'tool.arguments'` | Parsed, each string leaf redacted, serialized again; an input that is not JSON is one text |
| Each tool result's `output` | `'tool.result'` | Each string leaf |

A string leaf is redacted; an object key, a number, a boolean or `null` never is. System messages (your own instructions), provider data (sent back unchanged) and tool specs are never touched.

### `toolSelection(options): Middleware`

A middleware whose `prepareModel` offers, at each step, only the tools you name. `options` is a `ToolSelectionOptions`:

| Option | Default | Meaning |
|---|---|---|
| `select(ctx, tools)` | required | Returns the names to offer at this step, or a promise of them. `ctx` is the hook context (`runId`, `step`, `messages`, `usage`, `context`, `signal`), `tools` the planned tools. Names not in the request are ignored. |
| `always` | `[]` | Names offered at every step, whatever `select` returns |
| `endOn` | none | The agent's end tool, offered at every step. Give it the agent's own `endOn`: the hook cannot see it. A tool named by the agent's `toolChoice` goes in `always`. |

The agent's order of the tools is kept. A tool hidden at a step that the model calls anyway gets an error result coded `tool_not_offered`, never runs, and the run goes on.

## What to know before using it

- **Redacting a request is not redacting storage.** The transcript, the run store, the conversation store and the events streamed to clients keep the raw content, and streamed model output toward a client is not redacted. A summarizer receives raw content unless you pass its input through `redactMessages`.
- **Redact from the first request.** Adding, removing or changing a redaction in the middle of a run changes earlier messages, which invalidates the provider's prompt cache and any reasoning record bound to them.
- **No detector is complete.** What counts as personal data or a secret depends on your jurisdiction, language and domain; lugos ships no pattern.
- **Selection is not an authorization boundary across a recovery.** The offered names are not saved: after a durable run is recovered from a `reply` save point, every tool of the agent is accepted for that step's calls. A caller who narrows tools per tenant or by effect also denies those calls in a `beforeTool` hook.
- **Changing the tool list costs cache.** The tool list leads the provider's cached prefix, and on providers that bind reasoning records to their prefix, changing it invalidates the reasoning already in the transcript. A selection made once and kept for the run avoids both.
- **A request with no tool.** Some providers refuse a request with no tool while its history holds tool calls; a `select` that returns nothing, with no `endOn` and no `always` name, is your risk.

## Non-goals

- No detector, pattern or redaction mode; no asynchronous redaction (run a detector behind a network call before the run, or in a `prepareModel` hook of your own).
- No redaction of stores, of the event stream or of streamed output.
- No selection rule, ranking or embedding: `select` is yours.
- No clock, timer, randomness, network call or telemetry of its own.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
