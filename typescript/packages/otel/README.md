# @lugos/otel

> **Status: pre-alpha. Version 0.9.0 is on npm; this repository's code is ahead of it.** Milestone M6: `tracedAgent` records spans following the GenAI semantic conventions `v0.1.0`; M11 adds `evaluationEvent`; M12 adds the prompt and token-detail attributes; M13 adds `redact`, the caller's redaction of recorded content; M14 adds the GenAI metrics through the caller's `Meter` and trace propagation through a per-run `traceCarrier`; M20 records image and file parts by their kind and media type only.

**Guide:** [Tracing runs](https://github.com/belenos-org/lugos/blob/main/docs/guides/otel.md), a task-oriented walk-through with a complete program.

**Usage tests:** [test/usage](https://github.com/belenos-org/lugos/tree/main/typescript/packages/otel/test/usage), one small offline program per task an application performs with this package.

## Purpose

Records OpenTelemetry spans of lugos runs, following the GenAI semantic conventions `v0.1.0`. A traced agent wraps any agent and derives its spans from the run's events, with the tracer the application supplies. Nothing is traced without it, and message content is off by default ([ADR 0010](../../../docs/decisions/0010-mcp-client-and-otel.md)).

## Install

Version 0.9.0 is on npm:

```sh
bun add @lugos/otel @opentelemetry/api
```

`@opentelemetry/api` is a peer dependency (`^1.9.0`), so the application keeps a single copy of it. The application also installs the OpenTelemetry SDK and exporter it wants; `@lugos/otel` brings neither.

## Example

```ts runnable
import { defineAgent } from '@lugos/core'
import { tracedAgent } from '@lugos/otel'
import { fakeModel } from '@lugos/testing'
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'

// The application's own provider; here, spans kept in memory.
const exporter = new InMemorySpanExporter()
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })

const agent = defineAgent({
  name: 'assistant',
  model: fakeModel(
    [
      [
        { type: 'text-delta', delta: 'Hello, reader.' },
        { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: 9, outputTokens: 3 } },
      ],
    ],
    { id: 'example:small-model' },
  ),
  budget: { maxSteps: 2 },
})

// The traced agent is an agent: anything that takes one (a handler, a plugin) is traced as is.
const traced = tracedAgent(agent, { tracer: provider.getTracer('my-app') })
const result = await traced.run('Hi').result

await provider.forceFlush()
const names = exporter.getFinishedSpans().map((span) => span.name)
if (result.stopReason !== 'end' || names.join() !== 'chat small-model,invoke_agent assistant') {
  throw new Error(`unexpected spans: ${names.join()}`)
}
```

## API

### `tracedAgent(agent, options): Agent`

Returns an agent with the same name whose runs re-yield every event of the inner agent unchanged and record spans. Its handle behaves like any run handle:

- a consumer that breaks out of the events aborts the run (the inner agent gets a signal of its own, joined to `options.signal`), and the traced agent still reads the rest of the events, so that every span ends;
- a caller that only awaits `result` is traced too; `result` is the inner agent's;
- an exception of the caller's `tracer`, of one of its spans, of `meter` or of one of its instruments drops that one operation, never the run: `result` still resolves and every span the tracer started is still ended.

`options` (`TraceOptions`):

| Option | Default | Meaning |
|---|---|---|
| `tracer` | required | The application's tracer, from its own provider |
| `clock` | the system time | A lugos `Clock` that times the spans and metrics. It should be monotonic: the system time can step back (an NTP correction); a duration computed across such a step is recorded as 0, never negative |
| `parent` | none: the agent span is a root | An OpenTelemetry context holding the agent span's parent |
| `content` | `'none'` | `'span'` records message content on the spans (see below) |
| `agentId` | none | The caller's stable agent id, recorded as `gen_ai.agent.id` on every span of the agent's runs; lugos never generates one |
| `prompt` | none | `{ name, version }`: the caller's prompt, recorded as `gen_ai.prompt.name` and `gen_ai.prompt.version` on each `chat` span, never on the agent or tool spans. A resolved prompt of `@lugos/models` has this shape; a prompt label has no attribute in the conventions and is not recorded |
| `runAttributes` | none | `(options: RunOptions) => Record<string, string \| number \| boolean>`: called once per run with the run's options; its attributes go on that run's agent span, and lugos's own attributes overwrite any it repeats |
| `redact` | none | `(text, where) => string`, a `Redact`: your function that replaces what must not be recorded, applied with `content: 'span'` to each string leaf of the four content attributes (see below); never called with `content: 'none'` |
| `meter` | none: no metric | The application's `Meter`, from its own provider: the GenAI metrics of the same conventions are recorded through it (see below); its 14 instruments are created once, when `tracedAgent` is called |
| `carrier` | none: nothing propagated | `(options: RunOptions) => TraceCarrier \| undefined`: the run's trace carrier, for example from its context; the run's spans fill it (see below) |

**`redact`.** It receives each text with where it comes from (`RedactWhere`): the run's input (`'user'`), each text part of it when the input is a list of parts; each tool call's arguments (`'tool.arguments'`), parsed then walked, or as one text when they are not JSON; each tool result of kind `value`, and the `output` of tool content (`'tool.result'`), walked; and the run's output (`'assistant'`), a string as one text and a structured output walked. Object keys, numbers and booleans are never passed. The function is yours and synchronous: lugos ships no detector. A `redact` that throws leaves that content attribute out (fail closed) and the run goes on. `@lugos/context`'s `redaction` takes the same shape, so one function redacts model requests and spans alike.

### `Redact`, `RedactWhere`

The type of the `redact` option: `type Redact = (text: string, where: RedactWhere) => string`, where `where` is `'user'`, `'assistant'`, `'tool.arguments'` or `'tool.result'`.

**Caller identity.** `agentId` and `runAttributes` are how an application attaches its own agent id and user id to traces; without them no identity attribute exists. A user id is **personal data**: prefer an opaque or hashed value (`user.hash`, the conventions' advice when the id is confidential) to `user.id`, and never a name, email address or phone number. Both conventions are at *Development* stability.

```ts
import { type Agent } from '@lugos/core'
import { tracedAgent } from '@lugos/otel'
import type { Tracer } from '@opentelemetry/api'

type Session = { readonly userHash: string }

export function tracedDesk(agent: Agent<Session>, tracer: Tracer) {
  return tracedAgent(agent, {
    tracer,
    agentId: 'support-desk',
    runAttributes: ({ context }) => ({ 'user.hash': context?.userHash ?? 'anonymous' }),
  })
}
```

The spans of one run:

| Span | Kind | When | Attributes |
|---|---|---|---|
| `invoke_agent {agent}` | INTERNAL | `run.started` to `run.finished` or `run.error` | the caller's `runAttributes`, `gen_ai.operation.name`, `gen_ai.agent.name`, `gen_ai.agent.id` with `agentId`, `gen_ai.request.model`, `gen_ai.conversation.id` when the run has a conversation, `lugos.run.id`, the run's `gen_ai.usage.input_tokens` and `output_tokens` (the only usage attributes the conventions list for it: no detail count), `lugos.stop_reason` |
| `chat {model}` | CLIENT, child of the agent span | `step.started` to the step's `usage` | `gen_ai.provider.name` and `gen_ai.request.model` (the model id split on its first `:`; an id without `:` gives both the whole id), `gen_ai.request.stream`, `gen_ai.agent.name`, `gen_ai.agent.id` with `agentId`, `gen_ai.conversation.id`, `lugos.step`, `gen_ai.response.time_to_first_chunk`, `gen_ai.prompt.name` and `gen_ai.prompt.version` with `prompt`, the step's usage unless it is estimated, and its detail counts `gen_ai.usage.cache_read.input_tokens`, `gen_ai.usage.cache_write.input_tokens` and `gen_ai.usage.reasoning.output_tokens`, each only when the model call reports it non-zero |
| `execute_tool {tool}` | INTERNAL, child of the agent span | `tool.call` to its `tool.result` | `gen_ai.tool.name`, `gen_ai.tool.call.id`, `gen_ai.tool.type: 'function'`, `gen_ai.agent.name`, `gen_ai.agent.id` with `agentId`, `gen_ai.conversation.id`; `lugos.interrupted` when the run is interrupted while it waits; `lugos.resumed` for the call a resumed run completes. The span is started at its result, with the time of its `tool.call`. A call refused as `unknown_tool` or `tool_not_offered` names a tool the model made up: its span is named `execute_tool` with `gen_ai.tool.name: '_OTHER'`, and the name the model gave is recorded as `lugos.tool.requested_name` only with `content: 'span'` |

Stop reasons are values: a run that ends `max_steps`, `budget`, `denied`, `aborted` or `interrupted` has status UNSET. A tool error sets `error.type` to its code and status ERROR; a denied tool call sets `lugos.tool.result: 'denied'`, status UNSET; `run.error` ends the open spans with `error.type` (its code, else its name) and status ERROR. A model call that fails (an incomplete reply, or a provider error after which the core charges an estimated usage) ends its `chat` span with the same `error.type` and status ERROR, as its `gen_ai.client.inference.duration` measurement says. Status descriptions and span events are never built from error messages, which may hold content. A resumed run is a new `invoke_agent` span with the same `lugos.run.id`.

**Metrics.** With `meter`, a second fold over the same events records the instruments of `v0.1.0`, timed by the same clock as the spans, so that a duration equals its span's. Instruments are created with the conventions' bucket advice. The attribute sets are *inference* (`gen_ai.operation.name: 'chat'`, `gen_ai.provider.name`, `gen_ai.request.model`, the values of the step's `chat` span), *agent* (`gen_ai.operation.name: 'invoke_agent'`, `gen_ai.agent.name`, `gen_ai.request.model`) and *tool* (`gen_ai.tool.name`, `gen_ai.agent.name`). No metric attribute holds a run id, a conversation id or a `runAttributes` value: those stay on spans.

| Instrument | Kind, unit | Recorded | Attributes |
|---|---|---|---|
| `gen_ai.client.inference.duration` | histogram, `s` | per model call, as long as its `chat` span | inference, plus `error.type` when the model call failed |
| `gen_ai.client.inference.time_to_first_chunk` | histogram, `s` | at a model call's first delta, as `gen_ai.response.time_to_first_chunk` | inference |
| `gen_ai.client.inference.time_per_output_chunk` | histogram, `s` | at each later delta, from the previous one | inference |
| `gen_ai.client.inference.operation.input_tokens`, `.output_tokens` | histograms, `{token}` | per model call with exact usage | inference |
| `gen_ai.client.inference.usage.input_tokens`, `.output_tokens`, `.cache_read.input_tokens`, `.cache_write.input_tokens` | counters, `{token}` | each strictly positive exact count | inference, plus `gen_ai.token.modality: 'unknown'` |
| `gen_ai.client.inference.usage.reasoning.output_tokens` | counter, `{token}` | each strictly positive exact count | inference |
| `gen_ai.invoke_agent.duration` | histogram, `s` | per run, as long as its agent span | agent, plus `error.type` on `run.error` |
| `gen_ai.invoke_agent.inference_calls`, `.tool_calls` | histograms | per run: its model calls; its tool calls executed (a denied one is not) | agent |
| `gen_ai.execute_tool.duration` | histogram, `s` | per tool call started in the run, as long as its span | tool, plus `error.type` (the error code) for an error result; `gen_ai.tool.name` is `_OTHER` for a call refused as `unknown_tool` or `tool_not_offered`, so that the series stay bounded |

### `traceCarrier(propagator): TraceCarrier`

Puts the run's trace context on your own outbound requests: model calls through `@lugos/provider-http`, A2A requests and MCP `tools/call`. `propagator` is yours (`TextMapPropagator` of `@opentelemetry/api`, such as a W3C Trace Context one); lugos never uses the global one, never makes a context active and never reads the active one. Make one carrier per run and pass it in the run's context; `tracedAgent`'s `carrier` option picks it, and the run's spans set it as each event is folded: to the open `chat` span, else to the agent span, never to a tool span (the tool calls of a batch run side by side, so their requests are parented to the agent span). `headers()` gives what the propagator writes for that span; it gives `{}` before the run fills it and once the run's agent span has ended. `set` is called by `tracedAgent` only.

```ts
import { type Agent } from '@lugos/core'
import { type TraceCarrier, traceCarrier, tracedAgent } from '@lugos/otel'
import { httpProvider } from '@lugos/provider-http'
import type { TextMapPropagator, Tracer } from '@opentelemetry/api'

type Session = { readonly carrier: TraceCarrier }

export function runWithTraceContext(
  agent: Agent<Session>,
  tracer: Tracer,
  propagator: TextMapPropagator,
  input: string,
) {
  const traced = tracedAgent(agent, { tracer, carrier: ({ context }) => context?.carrier })
  const carrier = traceCarrier(propagator)
  const provider = httpProvider({
    baseURL: 'https://models.example.invalid/v1',
    headers: () => carrier.headers(),
  })
  // The model's id must be the agent's: a per-run model replaces it for this run only.
  return traced.run(input, { context: { carrier }, model: provider.chat('demo-model') })
}
```

The wiring is yours: a per-run model (`RunOptions.model`) whose `headers` returns `carrier.headers()`; `connectMcp`'s `meta`, which receives the tool call's context, reading the carrier from it; an A2A connection's `headers` reading a carrier it closes over, which carries the right context only when the connection is made per run. One carrier must not serve two concurrent runs. A run made without a carrier is traced as before.

### `evaluationEvent(record, options?): EvaluationEvent`

Builds the `gen_ai.evaluation.result` event of a score, from a feedback record of `@lugos/evals` or any object of the `Evaluation` shape `{ name, value?, label?, explanation?, error?, responseId? }`. It returns `{ name: 'gen_ai.evaluation.result', attributes }`, for the application to emit through its own Logs API, under the scored span's context when it kept one: lugos adds no logs dependency and does not parent the event.

| Attribute | From | When |
|---|---|---|
| `gen_ai.evaluation.name` | `name` | always |
| `gen_ai.evaluation.score.value` | `value` | when present |
| `gen_ai.evaluation.score.label` | `label` | when present |
| `gen_ai.response.id` | `responseId` | when present |
| `error.type` | `error`: one of `not_applicable`, `output_invalid`, `judge_failed`, `scorer_failed`, any other value as `_OTHER` | when present |
| `gen_ai.evaluation.explanation` | `explanation`, as `redact(explanation, 'assistant')` when `options.redact` is given | only with `content: 'event'`; the default is `'none'` |

A judge's explanation can quote user content, so it is recorded only on request, and through the same `redact` function as the trace when the caller passes it (`'assistant'`, since an explanation is model output; with `content: 'none'` it is never called); a record's free-text `reason` is never recorded. `gen_ai.agent.id` is never set from a run id.

### `GEN_AI_SEMCONV`

`'v0.1.0'`: the tag of `open-telemetry/semantic-conventions-genai` the spans follow.

## Limits

- **Pinned conventions in *Development*.** Every GenAI attribute of `v0.1.0` has the *Development* status; a later tag may rename attributes. `GEN_AI_SEMCONV` says which version lugos follows. lugos does not set `gen_ai.output.type`, `gen_ai.request.seed`, `gen_ai.request.choice.count`, `gen_ai.data_source.id` or `gen_ai.agent.description`, which it does not know.
- **Partial content option.** The conventions name four content modes; lugos offers `'none'` (`NO_CONTENT`, the default) and `'span'` (`SPAN_ONLY`): `gen_ai.input.messages` (the run's input) and `gen_ai.output.messages` (its output) on the agent span, `gen_ai.tool.call.arguments` and `gen_ai.tool.call.result` on the tool spans. The event modes need the logs API and are not offered. `gen_ai.system_instructions` is never set, and no environment variable is read.
- **Structured content needs api 1.10.** Content attributes are structured values: they need `@opentelemetry/api` 1.10 and an SDK of the 3.x line. Older SDKs may drop them; the other attributes work with api 1.9 and SDK 2.x.
- **Redaction covers telemetry only.** `redact` changes what spans record, and the explanation an evaluation event records when it is passed to `evaluationEvent` too, not the run's transcript, its stores or the events streamed to clients. Redact the same way from a run's first span, so that traces stay comparable.
- **No media.** With `content: 'span'`, an image or file part of the run's input is recorded as `{ type: 'blob', modality, mime_type }` (modality `image` or `document`), without its bytes and without its URL: a URL may be signed, so lugos departs here from the conventions' `UriPart`, whose `uri` is required. A tool content result is recorded as its `output` only. `redact` never sees a media part.
- **No provider data.** Provider data (a model's thinking blocks or encrypted reasoning, carried in the run's history) is in no event, so no span holds it, with `content: 'span'` too.
- **Pull-time timing.** Events carry no timestamps, so spans are timed when the consumer pulls each event: a slow consumer stretches them.
- **Token metrics only for exact usage.** The conventions ask for the per-call token histograms on every model call, failed ones included, with 0 when no usage was received. lugos records them, and the counters, only when the provider reported exact usage, whatever follows the model call: an estimated usage (a worst case lugos charged, as for a model call that failed before its reply finished) records no token measurement, since a 0 would bias the percentiles low and an estimate is not a count. A model call's duration carries `error.type` when the run ends with `run.error` right after it and the model call itself failed: its reply was incomplete (`model_incomplete`), or its usage is estimated and the error is not one the run raises after a complete reply (`tool_call_missing`, `output_invalid`, `run_store_failed`, `lease_lost`). So a run-level failure after a reply with exact usage leaves the model call successful, as its `chat` span is; a hook that fails right after a reply whose usage the provider did not report still marks the model call failed.
- **Resumed tool calls have no duration.** A resumed run executes its approved calls with no `tool.call` event: each counts in that run's `gen_ai.invoke_agent.tool_calls`, but records no `gen_ai.execute_tool.duration`, whose span is zero-length. Usage a tool reports is no inference and records no inference metric.
- **Chunk times include back-pressure.** Like spans, `time_to_first_chunk` and `time_per_output_chunk` are timed when the consumer pulls each delta. Held text arrives after its model call ended and records neither.
- **Propagated context leaves the process.** `traceparent`, and whatever else your propagator writes (`tracestate`, `baggage`), is sent with your requests; W3C forbids personal data in `tracestate`, and `baggage` is yours to keep free of it.
- **Nothing is traced without `tracedAgent`.** lugos never reads the global tracer provider or the active context, even when the application registers one.

## Non-goals

- No exporter, no global tracer provider, no environment read: the application supplies its tracer.
- No metrics for embeddings, servers, remote agents or MCP clients, no `gen_ai.client.operation.duration` (the conventions exclude it for these operations), and no emitted log events (`evaluationEvent` builds one for the application to emit); no MCP attributes; no propagation through an active context or a global propagator; no finish reasons, response ids or per-call input messages; no nesting of the provider's HTTP spans.
- No telemetry of lugos's own: spans go only to the caller's tracer.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
