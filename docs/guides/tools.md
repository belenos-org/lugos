# Guide: define tools from a schema with `@lugos/tools`

This guide gives an agent two tools defined from schemas: one that reads, one that writes behind a human's approval. The reference for every option is the [`@lugos/tools` README](../../packages/tools/README.md).

## The problem

A library wants an assistant that finds a book and reserves it for a member. Two things can go wrong with tools written by hand, as in the [core guide](core.md): the model may send input of the wrong shape, and a tool may return too much, too late, or something the application never meant to send. Reserving a book also changes the world, so a human must approve it first.

`defineTool` takes a schema once and derives the rest: the JSON Schema the model sees, the validation of the model's input before `execute` runs, the validation of what `execute` returns, a time limit and a cap on the result's size. It returns a plain core `Tool`, so any agent accepts it. Any schema library that implements Standard Schema and Standard JSON Schema works; this guide uses `zod` 4.

## A complete program

```ts runnable
import { defineAgent, toolError } from '@lugos/core'
import { fakeModel, sequentialIds } from '@lugos/testing'
import { defineTool } from '@lugos/tools'
import { z } from 'zod'

type Member = { readonly memberId: string }

const catalogue = [
  { isbn: '978-2-07-036822-8', title: 'L’Étranger', available: true },
  { isbn: '978-2-07-036024-6', title: 'La Peste', available: false },
]
const reservations = new Map<string, string>() // idempotency key -> reservation id

const searchBooks = defineTool({
  name: 'search_books',
  description: 'Search the catalogue by words of the title.',
  input: z.object({ query: z.string().min(1), limit: z.number().int().min(1).max(10).default(5) }),
  output: z.array(z.object({ isbn: z.string(), title: z.string(), available: z.boolean() })),
  effect: 'read',
  timeoutMs: 2_000,
  maxResultBytes: 2_000,
  execute: ({ query, limit }) =>
    catalogue.filter((book) => book.title.toLowerCase().includes(query.toLowerCase())).slice(0, limit),
})

const reserveBook = defineTool<{ isbn: string }, Member>({
  name: 'reserve_book',
  description: 'Reserve an available book for the member.',
  input: z.object({ isbn: z.string() }),
  output: z.object({ reservationId: z.string() }),
  effect: 'write',
  needsApproval: true, // a librarian approves every reservation
  idempotent: true, // the same key never reserves twice
  execute: ({ isbn }, ctx) => {
    const book = catalogue.find((candidate) => candidate.isbn === isbn)
    if (book === undefined || !book.available) return toolError('tool_failed', `${isbn} is not available`)
    const existing = reservations.get(ctx.idempotencyKey)
    if (existing !== undefined) return { reservationId: existing }
    const reservationId = `R-${reservations.size + 1} for ${ctx.context.memberId}`
    reservations.set(ctx.idempotencyKey, reservationId)
    return { reservationId }
  },
})

const model = fakeModel(
  [
    [
      { type: 'tool-call', callId: 'call-1', name: 'search_books', input: '{"query":"étranger"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage: { inputTokens: 200, outputTokens: 15 } },
    ],
    [
      { type: 'tool-call', callId: 'call-2', name: 'reserve_book', input: '{"isbn":"978-2-07-036822-8"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage: { inputTokens: 260, outputTokens: 15 } },
    ],
    [
      { type: 'text-delta', delta: 'L’Étranger is reserved for you.' },
      { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: 300, outputTokens: 9 } },
    ],
  ],
  { id: 'fake:librarian' },
)

const assistant = defineAgent<Member>({
  name: 'library-assistant',
  instructions: 'Help members find and reserve books. Reserve only what the member asked for.',
  model,
  tools: [searchBooks, reserveBook],
  budget: { maxSteps: 6 },
  ids: sequentialIds('lib-'),
})
const context = { memberId: 'm-17' }

// First execution: the search runs, then the reservation waits for a librarian.
const paused = await assistant.run('Please reserve L’Étranger.', { context }).result
if (paused.stopReason !== 'interrupted' || paused.state === undefined) throw new Error('expected a pause')
const [request] = paused.state.approvals
console.log(request?.call?.name, request?.effect) // 'reserve_book' 'write'

// The librarian approves; the run resumes from its JSON-safe state, in any process.
const resumed = await assistant.run(undefined, {
  context,
  resume: paused.state,
  approvals: { [request?.requestId ?? '']: { answer: 'approved' } },
}).result
console.log(resumed.stopReason, resumed.output) // 'end' 'L’Étranger is reserved for you.'
console.log([...reservations.values()]) // [ 'R-1 for m-17' ]
if (reservations.size !== 1) throw new Error('expected one reservation')
```

## The steps

1. **The input schema.** `input` is a `zod` object. `defineTool` turns it into the tool's `inputSchema`, the draft 2020-12 JSON Schema the model sees, in its *input* form: `limit` has a default, so the model may omit it. Before `execute` runs, the core validates the model's input with the same schema, so `execute` receives `{ query, limit }` already typed and with the default applied.
2. **The output schema.** `output` checks what `execute` returns. A value it refuses never reaches the model as data: it becomes an `output_invalid` error tool result. That is a guard against sending the model something you did not intend, such as an internal field.
3. **Time and size limits.** `timeoutMs` aborts the tool's own signal and returns `tool_timeout` at once, even if `execute` ignores the signal. `maxResultBytes` caps the result's JSON text: a larger result becomes a valid `{ truncated: true, originalBytes, preview }` value instead of flooding the model's context.
4. **Effects and approval.** `search_books` declares `effect: 'read'`; `reserve_book` declares `effect: 'write'` and `needsApproval: true`. Every tool call that would change the world waits for a human: the run ends with `interrupted`, and its state lists one `ApprovalRequest` per waiting tool call, with the tool call and its `effect`. `needsApproval` may also be a predicate, `(input, ctx) => boolean`, to ask only above a threshold (the [hitl guide](hitl.md) does so).
5. **Resume.** The state is JSON-safe: store it, show the request to a librarian, and resume with `run(undefined, { resume, approvals })` once they answered. The approved tool call runs; a denied one goes back to the model as a `denied` result. The [hitl guide](hitl.md) adds an approval desk with assignees, expiry and an audit trail.
6. **Idempotency.** Each tool call gets `ctx.idempotencyKey`, stable across the pause and the resume. Forward it to the service that does the work (here, the map of reservations), and declare `idempotent: true` only when the service deduplicates by that key.
7. **Retries.** `retrying(tool, { maxRetries, delayMs, sleep? })` runs an idempotent tool again after a throw, `tool_failed` or `tool_timeout`, with the very same `ctx`, so every attempt sends the same `idempotencyKey`. A tool that is not declared `idempotent: true` is returned unchanged and never retried: running a reservation twice is exactly what the key prevents. The delay between attempts is yours (`delayMs(retry)`, with any jitter you want), and an aborted run stops retrying. A retried `tool_timeout` may overlap the attempt that timed out, which the key makes harmless.

## Failure cases

Every bad tool call becomes an error tool result that goes back to the model, which may correct itself within `maxSteps`. Only a broken definition throws:

```ts runnable
import { defineAgent, LugosConfigError } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { defineTool } from '@lugos/tools'
import { z } from 'zod'

const call = (callId: string, name: string, input: string) => [
  { type: 'tool-call' as const, callId, name, input },
  { type: 'finish' as const, finishReason: { unified: 'tool-calls' as const } },
]
const done = [
  { type: 'text-delta' as const, delta: 'Sorry, I could not do it.' },
  { type: 'finish' as const, finishReason: { unified: 'stop' as const } },
]

const count = defineTool({
  name: 'count_copies',
  description: 'Count the copies of a book.',
  input: z.object({ isbn: z.string() }),
  output: z.number().int(),
  effect: 'read',
  execute: ({ isbn }) => (isbn === 'leak' ? 'internal: shelf B, vault code 0000' : 2),
})
const slow = defineTool({
  name: 'slow_lookup',
  description: 'A lookup that never answers.',
  input: z.object({}),
  effect: 'read',
  timeoutMs: 1_000,
  timeoutSignal: () => AbortSignal.abort(), // a timeout that has already fired, for the example
  execute: () => new Promise(() => {}),
})
const big = defineTool({
  name: 'export_catalogue',
  description: 'Export the whole catalogue.',
  input: z.object({}),
  effect: 'read',
  maxResultBytes: 100,
  execute: () => Array.from({ length: 50 }, (_, index) => `book ${index}`),
})

const agent = defineAgent({
  name: 'failing',
  model: fakeModel([
    call('c1', 'count_copies', '{"isbn":42}'), // input_invalid: isbn must be a string
    call('c2', 'count_copies', '{"isbn":"leak"}'), // output_invalid: a string is not a count
    call('c3', 'slow_lookup', '{}'), // tool_timeout
    call('c4', 'export_catalogue', '{}'), // truncated, still a value
    done,
  ]),
  tools: [count, slow, big],
  budget: { maxSteps: 6 },
})
for await (const event of agent.run('Try everything.')) {
  if (event.type !== 'tool.result') continue
  const { kind, output } = event.result
  console.log(kind, kind === 'value' ? output : JSON.stringify(output))
}
// error {"code":"input_invalid",…}
// error {"code":"output_invalid",…}   the leaked text never reaches the model
// error {"code":"tool_timeout",…}
// value { truncated: true, originalBytes: 491, preview: '["book 0","book 1",…' }

try {
  defineTool({ name: 'x', description: 'x', input: z.object({}), effect: 'read', maxResultBytes: 10, execute: () => 1 })
} catch (error) {
  if (error instanceof LugosConfigError) console.log(error.code, error.message)
}
```

- **`input_invalid`**: the model's input failed the input schema (or was not JSON). `execute` did not run.
- **`output_invalid`**: `execute` returned a value the output schema refused. The value is not sent; the model only learns that the tool failed.
- **`tool_timeout`**: the time limit fired. The tool's signal is aborted; a tool that honours it stops its work.
- **Truncated result**: not an error. The model receives a valid JSON value with a `preview` and the `originalBytes`, and can ask for less.
- **`tool_failed`**: `execute` threw, or returned `toolError('tool_failed', …)` on purpose, as `reserve_book` does for an unavailable book. Never put a secret in the message: the model reads it.
- **`denied`**: a human or a hook refused the tool call. The model receives a denied result and the run goes on.
- **`LugosConfigError`**: `defineTool` refuses a schema without a JSON Schema form, a `timeoutMs` that is not a positive number, or a `maxResultBytes` below 64.

## Next guide

The tools ran against a scripted model. The [provider-http guide](provider-http.md) connects the agent to a real inference endpoint, with credentials you supply at each request.
