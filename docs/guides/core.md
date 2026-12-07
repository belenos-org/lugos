# Guide: your first agent with `@lugos/core`

This guide builds an order-status assistant: an agent that answers a customer's question by calling one tool, within limits you set, and that tells you why it stopped. It is the first guide; it needs no other lugos knowledge. The reference for every option is the [`@lugos/core` README](../../typescript/packages/core/README.md).

## The problem

A shop wants an assistant that answers "Where is my order?". The answer must come from the shop's own data, never from the model's imagination, and the assistant must only see the orders of the customer who asks. The shop also wants hard limits: a bounded number of steps, a bounded number of tokens, and a way to cancel a run when the customer leaves.

`@lugos/core` gives you the pieces: an **agent** (a model, tools, middleware and a budget), a **run** that streams typed events, and a **stop reason** that says how the run ended. The core never picks a model or reaches the network: you pass a `ModelPort`, an adapter you build. Here a scripted model from `@lugos/testing` plays the model, so the program runs offline; the [provider-http guide](provider-http.md) swaps in a real endpoint.

## A complete program

```ts runnable
import { defineAgent, type Tool, toolError } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'

// What the application knows about the caller. It comes from your authentication, never from
// the model or from the user's message.
type Shop = { readonly customerId: string }

const orders = new Map([
  ['A-1001', { customerId: 'c-42', status: 'shipped, arriving Thursday' }],
  ['A-1002', { customerId: 'c-7', status: 'preparing' }],
])

const orderStatus: Tool<unknown, Shop> = {
  name: 'order_status',
  description: 'Look up the delivery status of one of the customer’s orders by its id.',
  inputSchema: {
    type: 'object',
    properties: { orderId: { type: 'string' } },
    required: ['orderId'],
    additionalProperties: false,
  },
  effect: 'read',
  execute(input, ctx) {
    const orderId =
      typeof input === 'object' && input !== null && 'orderId' in input ? String(input.orderId) : ''
    const order = orders.get(orderId)
    // Another customer's order is reported exactly like a missing one.
    if (order === undefined || order.customerId !== ctx.context.customerId) {
      return toolError('tool_failed', `no order ${orderId} for this customer`)
    }
    return { orderId, status: order.status }
  },
}

// A scripted model: model call 1 asks for the tool, model call 2 answers with its result.
const model = fakeModel(
  [
    [
      { type: 'tool-call', callId: 'call-1', name: 'order_status', input: '{"orderId":"A-1001"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage: { inputTokens: 120, outputTokens: 18 } },
    ],
    [
      { type: 'text-delta', delta: 'Your order A-1001 has shipped ' },
      { type: 'text-delta', delta: 'and arrives Thursday.' },
      { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: 190, outputTokens: 11 } },
    ],
  ],
  { id: 'fake:support' },
)

const assistant = defineAgent<Shop>({
  name: 'order-assistant',
  instructions: 'Answer questions about orders. Use order_status; never guess a status.',
  model,
  tools: [orderStatus],
  budget: { maxSteps: 4, maxInputTokens: 20_000, maxOutputTokens: 1_000 },
  clock: fixedClock(Date.UTC(2026, 0, 1)),
  ids: sequentialIds('order-'),
})

const leave = new AbortController() // abort it when the customer closes the chat
const run = assistant.run('Where is my order A-1001?', {
  context: { customerId: 'c-42' },
  signal: leave.signal,
})

for await (const event of run) {
  switch (event.type) {
    case 'tool.call':
      console.log('tool call', event.call.name, event.call.input)
      break
    case 'tool.result':
      console.log('tool result', event.result.kind, event.result.output)
      break
    case 'text.delta':
      console.log('text', event.delta)
      break
    case 'usage':
      console.log('usage', event.usage.inputTokens, event.usage.outputTokens)
      break
  }
}

const result = await run.result
if (result.error !== undefined) {
  console.log('failed:', result.error.code, result.error.message)
} else if (result.stopReason === 'end') {
  console.log('answer:', result.output) // 'Your order A-1001 has shipped and arrives Thursday.'
} else {
  console.log('stopped:', result.stopReason)
}
console.log(result.usage) // { inputTokens: 310, outputTokens: 29 }
if (result.output !== 'Your order A-1001 has shipped and arrives Thursday.') {
  throw new Error('unexpected output')
}
```

## The steps

1. **The caller's context.** `Shop` is the application's own value. You pass it with `run(input, { context })`, and every tool receives it as `ctx.context`. The tool filters orders by `ctx.context.customerId`, so the model can only ever see the caller's orders, whatever order id it asks for.
2. **The tool.** A core `Tool` is a plain object: a name, a description, a JSON Schema the model sees, an `effect` (`read`, `write` or `external`), and `execute`. `execute` receives the model's input parsed from JSON; a plain `Tool` does not validate it beyond JSON parsing, so the tool checks what it reads. The [tools guide](tools.md) replaces this with a schema that validates the input for you. To report a failure without throwing, the tool returns `toolError(code, message)`: the model receives an error tool result and can recover.
3. **The model.** Any `ModelPort` works. `fakeModel` answers model call *n* with turn *n* of its script, so the run is the same on every machine. Its first turn asks for the tool (`finishReason: tool-calls`); its second turn answers in text.
4. **The agent.** `defineAgent` checks the configuration and returns an immutable agent; it performs no I/O. `instructions` is a static string sent as the system message. The user's question and the tool results never go there: they travel in `user` and `tool` messages, so that text inside them cannot gain the system's authority. `budget.maxSteps` bounds the number of model calls; the token limits are totals for the run, checked before each model call. `clock` and `ids` are fixed so that run ids and times are deterministic; leave them out in production.
5. **The run.** `assistant.run(...)` returns a handle at once and starts nothing. Iterating it runs the agent and yields typed events: `run.started`, `step.started`, `tool.call`, `tool.result`, `text.delta`, `usage`, and one terminal event, `run.finished` or `run.error`. A step is one model call with the tool calls its reply triggers; this run has two steps.
6. **The result.** `run.result` is a fold of the same events, so it never disagrees with the stream. `stopReason` is `end` when the model answered, and `output` is the answer's text. `usage` sums the `usage` events: here 310 input tokens and 29 output tokens. lugos counts tokens and never computes money; a price cap is a `beforeModel` hook of yours (see the README's second example). When the provider reports them, `usage` also holds `cachedInputTokens`, `cacheWriteInputTokens` and `reasoningTokens`: subsets of the two totals, absent when unknown, never estimated, and not read by the budget; `addUsage` sums two usages, across runs for instance.
7. **Cancellation.** Aborting `leave` ends the run at once with `aborted`; the model and the tool see the signal. Breaking out of the `for await` loop before reading `result` aborts the run the same way.

### Rewrite a model request

A middleware's `prepareModel(ctx, request)` rewrites what a model call sends, its messages and its tools, without changing the run: the transcript, the run state, the stores and the events keep the original, and the hook runs again at each step. Here the shop offers the refund tool only to its billing desk, so the assistant's model never sees it, and the orders tool reports the tokens its own model call spent.

```ts runnable
import { defineAgent, type Middleware, type Tool } from '@lugos/core'
import { fakeModel } from '@lugos/testing'

const refunds: string[] = []
const orders: Tool = {
  name: 'orders',
  description: "Summarises the customer's orders.",
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: (_input, ctx) => {
    // This tool makes a model call of its own: it reports what that model call spent.
    ctx.reportUsage?.({ inputTokens: 40, outputTokens: 12 })
    return 'Order A-1001 shipped on Monday.'
  },
}
const refund: Tool = {
  name: 'refund',
  description: 'Refunds an order.',
  inputSchema: { type: 'object' },
  effect: 'write',
  execute: () => {
    refunds.push('A-1001')
    return 'refunded'
  },
}

// Your request hook: hide the refund tool and add a reminder, in the request only.
const shopDesk: Middleware = {
  prepareModel: (_ctx, request) => ({
    messages: [
      ...request.messages,
      { role: 'user', content: [{ type: 'text', text: 'Answer from the orders tool.' }] },
    ],
    tools: request.tools.filter((spec) => spec.name !== 'refund'),
  }),
}

const model = fakeModel([
  [
    // The model names the hidden tool anyway, for instance from an earlier transcript.
    { type: 'tool-call', callId: 'c1', name: 'refund', input: '{}' },
    { type: 'tool-call', callId: 'c2', name: 'orders', input: '{}' },
    { type: 'finish', finishReason: { unified: 'tool-calls' }, usage: { inputTokens: 100, outputTokens: 10 } },
  ],
  [
    { type: 'text-delta', delta: 'Order A-1001 shipped on Monday.' },
    { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: 150, outputTokens: 8 } },
  ],
])
const assistant = defineAgent({
  name: 'order-assistant',
  instructions: 'Answer questions about orders.',
  model,
  tools: [orders, refund],
  middleware: [shopDesk],
  budget: { maxSteps: 3 },
})

const run = assistant.run('Where is my order? Refund it if it is late.')
const results: string[] = []
for await (const event of run) {
  if (event.type === 'tool.result') results.push(`${event.result.name}: ${JSON.stringify(event.result.output)}`)
  if (JSON.stringify(event).includes('Answer from the orders tool.')) throw new Error('an event holds the view')
}
const result = await run.result

if (JSON.stringify(model.requests[0]?.tools.map((spec) => spec.name)) !== '["orders"]') throw new Error('refund was offered')
if (refunds.length !== 0 || !results[0]?.includes('tool_not_offered')) throw new Error('the hidden tool ran')
// The tool's usage is charged to the run: 100 + 40 + 150 input tokens, 10 + 12 + 8 output tokens.
if (result.usage.inputTokens !== 290 || result.usage.outputTokens !== 30) throw new Error('usage not counted')
```

1. **The view.** The hook receives the planned request, `{ messages, tools }`, and returns the one to send; several hooks run in declaration order, each on the previous one's result. Its context is a `StepContext` with the run's `signal`, which a slow hook passes on. It makes no decision: to stop a step, use `beforeModel`.
2. **What the core checks.** The system messages must be unchanged, and every tool must be one of the agent's own specs, unedited; the hook may drop, reorder or add user and assistant messages and hide tools. The budget is computed on the request actually sent.
3. **A hidden tool never runs.** A tool call to a tool of the agent that the step did not offer gets an error result coded `tool_not_offered`, and the run goes on. The offered names are not saved: after a recovery from a `reply` save point, every tool of the agent is accepted for that step's tool calls. Selection is not an authorization boundary across a recovery; deny in `beforeTool` what a tenant may not do.
4. **Usage a tool reports.** `ctx.reportUsage(usage)` adds tokens a tool spent to the run's usage and budget, in one `usage` event when the tool call settles, before its `tool.result`. A durable run journals it, so a recovery charges it once. Usage spent inside a hook is not reported this way: a summarizer's goes to your own counter. The [context guide](context.md) builds compaction, tool selection and redaction on this hook.

## Failure cases

Expected outcomes are values, not exceptions: a run that stops early resolves `result` with a `stopReason`, and a failure resolves it with `error`. Only a configuration mistake throws. This program triggers each case:

```ts runnable
import { defineAgent, LugosConfigError, type ModelStreamPart, type Tool } from '@lugos/core'
import { fakeModel } from '@lugos/testing'

const echo: Tool = {
  name: 'echo',
  description: 'Echo a text.',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  effect: 'read',
  execute: (input) => input,
}
const callEcho = (callId: string, input: string, name = 'echo'): ModelStreamPart[] => [
  { type: 'tool-call', callId, name, input },
  { type: 'finish', finishReason: { unified: 'tool-calls' }, usage: { inputTokens: 10, outputTokens: 5 } },
]
const answer: ModelStreamPart[] = [
  { type: 'text-delta', delta: 'Done.' },
  { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: 10, outputTokens: 2 } },
]

// max_steps: the model keeps asking for tools and the step limit ends the run.
const looping = defineAgent({
  name: 'looping',
  model: fakeModel([callEcho('c1', '{"text":"a"}'), callEcho('c2', '{"text":"b"}')]),
  tools: [echo],
  budget: { maxSteps: 2 },
})
console.log((await looping.run('Go.').result).stopReason) // 'max_steps'

// budget: the request cannot fit the input tokens left, so the model is never called.
const tight = defineAgent({ name: 'tight', model: fakeModel([answer]), budget: { maxSteps: 4, maxInputTokens: 10 } })
const overBudget = await tight.run('A question longer than ten tokens.').result
console.log(overBudget.stopReason, overBudget.usage) // 'budget' { inputTokens: 0, outputTokens: 0 }

// aborted: the caller's signal fired before the first model call.
const gone = new AbortController()
gone.abort()
console.log((await tight.run('Hi', { signal: gone.signal }).result).stopReason) // 'aborted'

// Error tool results: an unknown tool and invalid JSON go back to the model, and the run goes on.
const sloppy = defineAgent({
  name: 'sloppy',
  model: fakeModel([callEcho('c1', '{}', 'delete_everything'), callEcho('c2', '{not json'), answer]),
  tools: [echo],
  budget: { maxSteps: 4 },
})
for await (const event of sloppy.run('Go.')) {
  if (event.type === 'tool.result') console.log(event.result.kind, event.result.output)
  // 'error' { code: 'unknown_tool', … }, then 'error' { code: 'input_invalid', … }
}

// run.error: a reply cut short by the output limit is not an answer.
const cut = defineAgent({
  name: 'cut',
  model: fakeModel([[{ type: 'text-delta', delta: 'Your order is' }, { type: 'finish', finishReason: { unified: 'length' } }]]),
  budget: { maxSteps: 4 },
})
const incomplete = await cut.run('Where is my order?').result
console.log(incomplete.stopReason, incomplete.error?.code) // undefined 'model_incomplete'

// A configuration mistake throws at once, before any run.
try {
  defineAgent({ name: 'broken', model: fakeModel([]), budget: { maxSteps: 0 } })
} catch (error) {
  console.log(error instanceof LugosConfigError) // true
}
```

- **`max_steps`**: the run made `budget.maxSteps` steps without a final answer. Raise the limit only if the task needs it; a model that loops on tools usually needs better instructions.
- **`budget`**: the next model call could not fit the token limits, so it was not made. Nothing is charged for a model call that never started.
- **`aborted`**: the caller's signal fired. A model call that was in flight is still charged.
- **`denied`** and **`interrupted`**: a middleware hook denied the model call, or a tool call waits for a human. The [hitl guide](hitl.md) covers approvals.
- **Error tool results** (`unknown_tool`, `tool_not_offered`, `input_invalid`, `tool_failed`, `tool_timeout`): they do not stop the run. The model receives them and may try again within `maxSteps`. Never put an internal secret in a tool error's message: the model reads it.
- **`run.error`**: a failure, with a stable `code`, such as `model_incomplete` for a reply that ended with `length`, `content-filter`, `error` or `interrupted`, `request_invalid` for a `prepareModel` hook that changed a system message or offered a tool the agent lacks (the model is not called), or the provider's error for a failed model call. `result` resolves; it does not reject.
- **`LugosConfigError`**: thrown by `defineAgent` or `run` for a configuration that can never work, such as `maxSteps: 0`, two tools with the same name or a resume without every answer.

## Next guide

The program above ran a scripted model. The [testing guide](testing.md) shows how to test an agent like this one deterministically: scripted models, fixed clocks and ids, network denial and contract suites.
