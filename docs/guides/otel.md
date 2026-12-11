# Guide: trace runs with `@lugos/otel`

This guide traces an agent with OpenTelemetry: one span per run, per model call and per tool call, with token usage and stop reasons, and no message content unless you ask for it. The reference for every option and attribute is the [`@lugos/otel` README](../../typescript/packages/otel/README.md).

## The problem

A support assistant runs in production. The operations team wants to see, for each run, how many steps it took, how many tokens it used, which tools ran and which failed, and which (pseudonymous) user it served. The privacy officer wants no user message, tool argument or answer in the tracing backend by default.

`tracedAgent(agent, options)` wraps any agent and records spans that follow the OpenTelemetry GenAI semantic conventions `v0.1.0`, derived from the run's events, with the tracer your application supplies. lugos never reads a global tracer provider, sets up no exporter and reads no environment variable: nothing is traced unless you wrap the agent. Message content is off by default. The program below uses the OpenTelemetry SDK's in-memory exporter, so the spans can be read back offline.

## A complete program

```ts runnable
import { defineAgent, type Tool } from '@lugos/core'
import { tracedAgent } from '@lugos/otel'
import { fakeModel, fixedClock } from '@lugos/testing'
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'

// The application's own provider and exporter; in production, an exporter to your backend.
const exporter = new InMemorySpanExporter()
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })

type Session = { readonly userHash: string }

const lookup: Tool<unknown, Session> = {
  name: 'lookup_order',
  description: 'Look up an order.',
  inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  effect: 'read',
  execute: () => ({ status: 'shipped' }),
}
const agent = defineAgent<Session>({
  name: 'support',
  instructions: 'Answer questions about orders.',
  model: fakeModel(
    [
      [
        { type: 'tool-call', callId: 'c1', name: 'lookup_order', input: '{"id":"A-1"}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' }, usage: { inputTokens: 80, outputTokens: 12 } },
      ],
      [
        { type: 'text-delta', delta: 'Order A-1 has shipped.' },
        { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: 110, outputTokens: 7 } },
      ],
    ],
    { id: 'example:small-model' },
  ),
  tools: [lookup],
  budget: { maxSteps: 4 },
})

const traced = tracedAgent(agent, {
  tracer: provider.getTracer('support-app'),
  agentId: 'support-desk', // your stable id for this agent
  runAttributes: ({ context }) => ({ 'user.hash': context?.userHash ?? 'anonymous' }), // never a name or email
  clock: fixedClock(Date.UTC(2026, 0, 1), 5),
})

// The traced agent is an agent: run it, or pass it to a handler or plugin, as is.
const result = await traced.run('Where is order A-1?', { context: { userHash: 'u-9f3a' } }).result
await provider.forceFlush()

const spans = exporter.getFinishedSpans()
for (const span of spans) console.log(span.name)
// chat small-model, execute_tool lookup_order, chat small-model, invoke_agent support
const run = spans.find((span) => span.name === 'invoke_agent support')
console.log(run?.attributes['gen_ai.usage.input_tokens'], run?.attributes['gen_ai.usage.output_tokens']) // 190 19
console.log(run?.attributes['lugos.stop_reason'], run?.attributes['user.hash']) // end u-9f3a
console.log(spans.some((span) => 'gen_ai.input.messages' in span.attributes)) // false: no content

if (result.stopReason !== 'end' || run?.attributes['gen_ai.agent.id'] !== 'support-desk') {
  throw new Error('the run was not traced as expected')
}
```

## The steps

1. **Your provider.** The application builds its OpenTelemetry `TracerProvider` and exporter, and keeps a single copy of `@opentelemetry/api` (a peer dependency). `@lugos/otel` brings neither an SDK nor an exporter.
2. **The agent.** Nothing about tracing goes in `defineAgent`: the agent is the same, traced or not.
3. **`tracedAgent`.** It returns an agent with the same name. Each run re-yields every event of the inner agent unchanged and turns them into spans with your `tracer`. `clock` times the spans (here fixed, for a reproducible output; leave it out in production).
4. **Identity is yours.** `agentId` becomes `gen_ai.agent.id` on every span. `runAttributes` is called once per run with its options and puts your attributes on the agent span; here a hashed user id from the run's context. A user id is personal data: send an opaque or hashed value, never a name, email address or phone number. Without these options no identity attribute exists.
5. **The spans.** `invoke_agent support` covers the run, with its total usage, `lugos.run.id` and `lugos.stop_reason`. Each step has a `chat {model}` CLIENT span with that model call's usage and time to first chunk, and each tool call an `execute_tool {tool}` span (`execute_tool` with `gen_ai.tool.name: '_OTHER'` when the model called a tool the agent does not have or the step did not offer: that name is model output). Spans end in the order shown: children first.
6. **No content.** With the default `content: 'none'`, no span holds the user's question, the tool arguments, the tool results or the answer. `content: 'span'` records them, for a backend that may hold them; system instructions and provider data (such as thinking blocks) are never recorded. With `content: 'span'`, pass `redact: (text, where) => …`, your own function, to replace what must not reach the backend: it receives each string of the input, the tool arguments, the tool results and the output; the [context guide](context.md) uses the same function for model requests.
7. **The prompt and the token details.** When the instructions come from a prompt source ([models guide](models.md)), pass `prompt: { name, version }` to `tracedAgent`: each `chat` span then carries `gen_ai.prompt.name` and `gen_ai.prompt.version`, so a trace shows which prompt version answered. A label is not recorded, since the conventions define no attribute for it. A `chat` span also carries `gen_ai.usage.cache_read.input_tokens`, `gen_ai.usage.cache_write.input_tokens` and `gen_ai.usage.reasoning.output_tokens` when the model call reports them and they are not zero; the agent span keeps only the two totals.

### Redact recorded content

With `content: 'span'`, the spans hold the run's input, the tool arguments, the tool results and the output. `redact`, your synchronous function, replaces what must not reach the backend in each of their strings before it is recorded; `where` tells them apart. Pass the same function to `redaction` in `@lugos/context`, and the model calls send the texts the traces record.

```ts runnable
import { defineAgent } from '@lugos/core'
import { type Redact, tracedAgent } from '@lugos/otel'
import { fakeModel } from '@lugos/testing'
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'

const exporter = new InMemorySpanExporter()
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
// Your detector: lugos ships none. Here, sixteen digits.
const redact: Redact = (text) => text.replaceAll(/\b\d{16}\b/g, '[card]')

const agent = defineAgent({
  name: 'billing',
  model: fakeModel([
    [
      { type: 'tool-call', callId: 'c1', name: 'refund', input: '{"card":"4111111111111111"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'text-delta', delta: 'Refunded to 4111111111111111.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ]),
  tools: [
    {
      name: 'refund',
      description: 'Refunds a card.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: () => ({ card: '4111111111111111', amount: 20 }),
    },
  ],
  budget: { maxSteps: 2 },
})
const traced = tracedAgent(agent, { tracer: provider.getTracer('billing-app'), content: 'span', redact })

await traced.run('Refund 4111111111111111, please.').result
await provider.forceFlush()
const spans = exporter.getFinishedSpans()

if (JSON.stringify(spans.map((span) => span.attributes)).includes('4111111111111111')) {
  throw new Error('a card number reached the backend')
}
const tool = spans.find((span) => span.name === 'execute_tool refund')?.attributes
if (JSON.stringify(tool?.['gen_ai.tool.call.result']) !== '{"card":"[card]","amount":20}') throw new Error('not redacted')
```

With the default `content: 'none'`, `redact` is never called, since nothing is recorded. A score's evaluation event (`evaluationEvent`) records no explanation by default either. A judge's explanation can quote the user, so with `content: 'event'` pass the same `redact`: the explanation is recorded as `redact(explanation, 'assistant')`, since it is model output. Python's `evaluation_event(record, content="event", redact=redact)` and Rust's `evaluation_event(&record, options)`, with the `content` and `redact` fields of `EvaluationEventOptions`, do the same.

```ts runnable
import { evaluationEvent, type Redact } from '@lugos/otel'

const redact: Redact = (text) => text.replaceAll(/\b\d{16}\b/g, '[card]')
const score = { name: 'grounded', value: 0, explanation: 'The answer repeats the card 4111111111111111.' }

console.log(evaluationEvent(score).attributes) // { 'gen_ai.evaluation.name': 'grounded', 'gen_ai.evaluation.score.value': 0 }
const event = evaluationEvent(score, { content: 'event', redact })
console.log(event.attributes['gen_ai.evaluation.explanation']) // 'The answer repeats the card [card].'
if (event.attributes['gen_ai.evaluation.explanation'] !== 'The answer repeats the card [card].') throw new Error('not redacted')
```

Emit the event through your own Logs API, under the scored span's context when you kept it: lugos adds no logs dependency.

### Record the GenAI metrics

Pass your `Meter` as `meter`, from the `MeterProvider` your application already configures, and the traced agent records the metrics of the same pinned conventions: per model call its duration, chunk times and exact token counts; per run its duration and how many model calls and tool calls it made; per tool call its duration. Its 14 instruments are created once, when `tracedAgent` is called. A duration equals its span's, since both are folded from the same events and clock. No metric attribute holds a run id, a conversation id or a `runAttributes` value: those stay on spans, where they cost nothing in cardinality.

```ts runnable
import { defineAgent } from '@lugos/core'
import { tracedAgent } from '@lugos/otel'
import { fakeModel } from '@lugos/testing'
import { createNoopMeter, type Meter } from '@opentelemetry/api'
import { TracerProvider } from '@opentelemetry/sdk-trace'

// Your meter; this stand-in prints the histograms and counters the run records.
const recorded: string[] = []
const meter: Meter = Object.assign(Object.create(createNoopMeter()), {
  createHistogram: (name: string) => ({ record: (value: number) => recorded.push(`${name} ${value}`) }),
  createCounter: (name: string) => ({ add: (value: number) => recorded.push(`${name} ${value}`) }),
})

const agent = defineAgent({
  name: 'support',
  model: fakeModel([
    [
      { type: 'text-delta', delta: 'Hello.' },
      { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: 12, outputTokens: 3 } },
    ],
  ]),
  budget: { maxSteps: 1 },
})
const traced = tracedAgent(agent, { tracer: new TracerProvider().getTracer('app'), meter })
await traced.run('Hi').result

console.log(recorded.filter((line) => line.includes('tokens')))
// [ 'gen_ai.client.inference.operation.input_tokens 12', …, 'gen_ai.client.inference.usage.output_tokens 3' ]
if (!recorded.includes('gen_ai.invoke_agent.inference_calls 1')) throw new Error('no run metric')
```

Token measurements are recorded only for exact usage, whatever follows the model call: an estimated usage (a model call that failed before its reply finished has one) records none, a departure from the conventions, which ask for 0 (see the README's limits). A resumed run's approved tool calls count in `gen_ai.invoke_agent.tool_calls` but record no duration, and chunk times include the consumer's back-pressure, as span times do.

### Propagate trace context

Your outbound requests can carry the trace context of the span lugos opened for them: a model call's `chat` span, else the run's agent span. Make one `traceCarrier(propagator)` per run with your propagator, pass it in the run's context, and tell `tracedAgent` where to find it with `carrier`. Your request callbacks then read `carrier.headers()`: a per-run model's `headers` in `@lugos/provider-http`, an A2A connection's `headers`, or `connectMcp`'s `meta` ([mcp guide](mcp.md)). lugos never uses the global propagator, never makes a context active and never reads the active one.

```ts runnable
import { defineAgent, type ModelPort } from '@lugos/core'
import { type TraceCarrier, traceCarrier, tracedAgent } from '@lugos/otel'
import { fakeModel } from '@lugos/testing'
import { isSpanContextValid, type TextMapPropagator, trace } from '@opentelemetry/api'
import { TracerProvider } from '@opentelemetry/sdk-trace'

// Your propagator; this one writes W3C's traceparent only.
const w3c: TextMapPropagator = {
  inject(context, carrier, setter) {
    const span = trace.getSpanContext(context)
    if (span !== undefined && isSpanContextValid(span)) setter.set(carrier, 'traceparent', `00-${span.traceId}-${span.spanId}-01`)
  },
  extract: (context) => context,
  fields: () => ['traceparent'],
}
type Session = { readonly carrier: TraceCarrier }

const sent: Readonly<Record<string, string>>[] = []
// A model built per run, whose requests read the run's carrier; with provider-http this is
// `httpProvider({ …, headers: () => carrier.headers() }).chat(id)`.
const modelFor = (carrier: TraceCarrier): ModelPort => {
  const replies = fakeModel([[{ type: 'text-delta', delta: 'Hello.' }, { type: 'finish', finishReason: { unified: 'stop' } }]], { id: 'demo:demo-model' })
  return { id: replies.id, stream: (request) => (sent.push(carrier.headers()), replies.stream(request)) }
}
const agent = defineAgent<Session>({ name: 'support', model: fakeModel([], { id: 'demo:demo-model' }), budget: { maxSteps: 1 } })
const traced = tracedAgent(agent, { tracer: new TracerProvider().getTracer('app'), carrier: ({ context }) => context?.carrier })

const carrier = traceCarrier(w3c)
await traced.run('Hi', { context: { carrier }, model: modelFor(carrier) }).result
console.log(sent) // [ { traceparent: '00-<trace id>-<chat span id>-01' } ]
if (!sent[0]?.traceparent?.startsWith('00-')) throw new Error('no trace context sent')
if (Object.keys(carrier.headers()).length !== 0) throw new Error('the ended run still propagates')
```

One carrier must not serve two concurrent runs. The tool calls of a batch run side by side, so their requests are parented to the agent span, never to a sibling's tool span. An A2A connection's `headers` carries the right context only when the connection is made per run. Whatever your propagator writes, `tracestate` and `baggage` included, leaves the process: W3C forbids personal data in `tracestate`. A run made without a carrier is traced as before and propagates nothing.

## Failure cases

Stop reasons are values, so a run that stops early is not an error span. Failures are:

```ts runnable
import { defineAgent, type Tool, toolError } from '@lugos/core'
import { tracedAgent } from '@lugos/otel'
import { fakeModel } from '@lugos/testing'
import { SpanStatusCode } from '@opentelemetry/api'
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'

const exporter = new InMemorySpanExporter()
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
const tracer = provider.getTracer('support-app')
const statusOf = (name: string) => {
  const span = exporter.getFinishedSpans().find((candidate) => candidate.name === name)
  return [span?.status.code === SpanStatusCode.ERROR ? 'ERROR' : 'UNSET', span?.attributes['error.type']]
}

// A tool error: the tool span is ERROR with the error code; the run goes on and ends `end`.
const broken: Tool = {
  name: 'lookup_order',
  description: 'Look up an order.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () => toolError('tool_failed', 'the order service is down'),
}
const withTool = defineAgent({
  name: 'support',
  model: fakeModel([
    [
      { type: 'tool-call', callId: 'c1', name: 'lookup_order', input: '{}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'text-delta', delta: 'Sorry, try later.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ]),
  tools: [broken],
  budget: { maxSteps: 4 },
})
await tracedAgent(withTool, { tracer }).run('Where is A-1?').result
console.log(statusOf('execute_tool lookup_order'), statusOf('invoke_agent support')) // [ 'ERROR', 'tool_failed' ] [ 'UNSET', undefined ]
exporter.reset()

// A failed run: run.error ends the open spans with status ERROR and its code.
const cut = defineAgent({
  name: 'cut',
  model: fakeModel([[{ type: 'text-delta', delta: 'Your order' }, { type: 'finish', finishReason: { unified: 'length' } }]]),
  budget: { maxSteps: 2 },
})
await tracedAgent(cut, { tracer }).run('Where is A-1?').result
console.log(statusOf('invoke_agent cut')) // [ 'ERROR', 'model_incomplete' ]
exporter.reset()

// A stop reason is not an error: max_steps leaves the status UNSET.
const looping = defineAgent({
  name: 'looping',
  model: fakeModel([
    [
      { type: 'tool-call', callId: 'c1', name: 'lookup_order', input: '{}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
  ]),
  tools: [broken],
  budget: { maxSteps: 1 },
})
await tracedAgent(looping, { tracer }).run('Where is A-1?').result
const loopingRun = exporter.getFinishedSpans().find((span) => span.name === 'invoke_agent looping')
console.log(statusOf('invoke_agent looping')[0], loopingRun?.attributes['lugos.stop_reason']) // UNSET max_steps
```

- **A tool error** (`tool_failed`, `input_invalid`, `tool_timeout`…) sets `error.type` to its code and the tool span's status to ERROR. A denied tool call is not an error: it sets `lugos.tool.result: 'denied'`.
- **`run.error`** ends every open span with status ERROR and `error.type`, the error's code (else its name). The `chat` span of a model call that failed (an incomplete reply, or a provider error) ends the same way, though its usage was already reported.
- **Stop reasons** (`max_steps`, `budget`, `denied`, `aborted`, `interrupted`) leave the status UNSET and are recorded as `lugos.stop_reason`. An interrupted run marks the waiting tool span `lugos.interrupted`; the resumed run is a new `invoke_agent` span with the same `lugos.run.id`.
- **No message text in statuses.** Status descriptions and span events are never built from error messages, which may hold content.
- **Nothing traced.** If you see no span, check that you run the traced agent, not the inner one: lugos never uses a globally registered provider.
- **Timing.** Spans are timed when the consumer pulls each event, so a slow consumer stretches them.
- **A tool's reported usage.** Usage a tool reports, such as a subagent's, is in the agent span's totals and in no `chat` span. A subagent traced with its own `tracedAgent` starts a new trace unless you propagate a context: the tool receives none.

## Next guide

The last guide, [a2a](a2a.md), lets an agent delegate a task to a remote agent over the A2A protocol, as one tool.
