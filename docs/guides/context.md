# Guide: compact long runs, select tools and redact model requests with `@lugos/context`

This guide offers a helpdesk assistant only the tools each step needs, keeps customers' e-mail addresses out of what its model calls send, and keeps a long research run inside the model's context window. The reference for every option is the [`@lugos/context` README](../../typescript/packages/context/README.md).

## The problem

A helpdesk assistant has a search tool, a tool that opens tickets and a help tool. While the user is asking a question, the team wants the model to see only the search and help tools: fewer tools mean fewer wrong calls and a shorter request. The assistant also reads customer records, which hold e-mail addresses, and the team's policy is that no address leaves the process toward the model provider; the run's own transcript, used for audits and evaluations, must keep everything.

A research assistant of the same team runs for dozens of steps; its transcript outgrows the model's context window, and every step resends it all.

`@lugos/context` gives three middlewares over the core's `prepareModel` hook, which rewrites the request a model call sends, never the transcript. `toolSelection({ select })` calls your `select` at each step and hides the tools it does not name; a hidden tool the model calls anyway is refused with `tool_not_offered`. `redaction(redact)` applies your function to each user text, assistant text, tool call input and tool result of the request. `compaction({ trigger, summarize, keepSteps, chunkSteps, memo })` replaces the oldest steps with your summarizer's summary once your trigger holds. There is no default rule, detector, threshold or summary prompt: each is yours.

## A complete program

```ts runnable
import { redaction, toolSelection } from '@lugos/context'
import { defineAgent, type Tool } from '@lugos/core'
import { fakeModel } from '@lugos/testing'

const tool = (name: string, effect: Tool['effect'], value: unknown): Tool => ({
  name,
  description: `The ${name} tool.`,
  inputSchema: { type: 'object' },
  effect,
  execute: () => JSON.stringify(value),
})

// Your rule: while the last user text is a question, offer the search tool only.
const select = (ctx: { messages: readonly unknown[] }) =>
  JSON.stringify(ctx.messages.at(-1)).includes('?') ? ['customer'] : ['customer', 'open_ticket']
// Your detector: here, any e-mail address.
const hideEmails = (text: string) => text.replaceAll(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')

const model = fakeModel([
  [
    { type: 'tool-call', callId: 'c1', name: 'customer', input: '{"id":"42"}' },
    { type: 'finish', finishReason: { unified: 'tool-calls' } },
  ],
  [
    { type: 'text-delta', delta: 'Your account is active.' },
    { type: 'finish', finishReason: { unified: 'stop' } },
  ],
])
const agent = defineAgent({
  name: 'helpdesk',
  instructions: 'Answer account questions.',
  model,
  tools: [
    tool('customer', 'read', { id: '42', email: 'ada@example.org', status: 'active' }),
    tool('open_ticket', 'write', 'opened'),
    tool('help', 'read', 'See the help pages.'),
  ],
  // Redaction goes last, so that it also covers what earlier hooks add.
  middleware: [toolSelection({ select, always: ['help'] }), redaction(hideEmails)],
  budget: { maxSteps: 2 },
})

const result = await agent.run('I am ada@example.org, is my account active?').result

if (result.output !== 'Your account is active.') throw new Error('no answer')
const offered = model.requests[0]?.tools.map((spec) => spec.name)
if (JSON.stringify(offered) !== '["customer","help"]') throw new Error('wrong tools offered')
for (const request of model.requests) {
  if (JSON.stringify(request.messages).includes('ada@example.org')) {
    throw new Error('an address reached the model')
  }
}
```

## The steps

1. **Write your selection rule.** `select(ctx, tools)` receives the hook context (the run id, the step about to start, the transcript, the usage so far, your per-run `context` and the run's `signal`) and the planned tools, and returns the names to offer, or a promise of them. A rule that ranks tools by embedding calls your own embedding port inside `select`.
2. **Keep the tools that must stay.** `always` names tools offered at every step. Pass the agent's end tool as `endOn`, since the hook cannot see the agent's configuration, and put a tool named by the agent's `toolChoice` in `always`.
3. **Write your redaction function.** `redact(text, where)` returns the text with what must not leave the process replaced. It is synchronous; `where` tells a user text (`'user'`), an assistant text (`'assistant'`), a tool call's input (`'tool.arguments'`) and a tool result (`'tool.result'`) apart. A tool call's input and a tool result are walked leaf by leaf, so the input stays valid JSON; object keys, numbers and booleans are kept.
4. **Put redaction last.** Middlewares' `prepareModel` hooks run in declaration order, each on the previous one's request; redaction last covers what earlier hooks add.
5. **Redact a summarizer's input yourself.** `redactMessages(messages, redact)` is the same walk as a pure function, for a model call of your own.
6. **Redact traces with the same function.** `tracedAgent` in `@lugos/otel` takes the same function as its `redact` option, so that a run traced with `content: 'span'` records the same redacted texts that its model calls send.

### Compact a long run

`compaction` keeps the last `keepSteps` steps verbatim and replaces the steps before them, by whole chunks of `chunkSteps`, with one user message holding your summary. The summary is memoised by the messages it replaces, so between two moves of the cut every request starts the same way and the provider's cached prefix holds.

```ts runnable
import { compaction } from '@lugos/context'
import { defineAgent, type ModelStreamPart } from '@lugos/core'
import { fakeModel } from '@lugos/testing'

const read = (n: number): ModelStreamPart[] => [
  { type: 'tool-call', callId: `c${n}`, name: 'read_page', input: JSON.stringify({ page: n }) },
  { type: 'finish', finishReason: { unified: 'tool-calls' } },
]
const model = fakeModel([
  read(1),
  read(2),
  read(3),
  read(4),
  [
    { type: 'text-delta', delta: 'Report written.' },
    { type: 'finish', finishReason: { unified: 'stop' } },
  ],
])
const memo = new Map<string, string>()
const agent = defineAgent({
  name: 'researcher',
  instructions: 'Write the report.',
  model,
  tools: [
    {
      name: 'read_page',
      description: 'Reads one page.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: (input) => `page ${JSON.stringify(input)}`,
    },
  ],
  middleware: [
    compaction({
      // Your trigger: here, more than three steps in the transcript; in production, its size.
      trigger: ({ messages }) => messages.filter((m) => m.role === 'assistant').length > 3,
      // Your summarizer: in production, a model call of your own over the head.
      summarize: async (head) => ({ text: `Read ${head.length} messages of notes.` }),
      keepSteps: 1,
      chunkSteps: 2,
      memo,
      onUsage: () => {}, // the summarizer's usage is yours to count
    }),
  ],
  budget: { maxSteps: 5 },
})

const result = await agent.run('Read the pages and write the report.').result
if (result.output !== 'Report written.') throw new Error('no report')
const last = model.requests.at(-1)?.messages ?? []
if (last[1]?.role !== 'user' || !JSON.stringify(last[1]).includes('Read 5 messages')) {
  throw new Error('the oldest steps were not summarised')
}
```

1. **Choose a monotone trigger.** It sees the planned messages, their size in bytes (an upper bound on tokens) and the run's usage; the transcript only grows, so a trigger on its size stays true once true.
2. **Write your summarizer.** It receives the head without the system message, the run's input included, and the hook context of the step: the run id, your `context` and the run's signal. Put the head in your own model call's user message, never in its system role, and pass it through `redactMessages` if it must be redacted.
3. **Bring a memo.** A `Map` fits; share one across runs of one agent to reuse summaries, and give each compaction sharing it a `namespace`. The memo key is the head alone: when your summarizer depends on the tenant in `context`, use one memo, or one `namespace`, per tenant.
4. **Count the summarizer's usage.** It is not charged to the run: `onUsage` receives it with the run id and the step.

### In Python and Rust

The Python and Rust implementations give the same three middleware, with the same memo keys and the same redacted requests (their [READMEs](../../python/context/README.md) list every option). With images and files, they count each image or file part in the trigger's request size as the reference does, `media_tokens` bytes (core's `MEDIA_TOKENS`, 2,000, unless you give the agent's `budget.media_tokens`), and redaction keeps the parts as they are while it redacts the text parts of tool content.

- **Python** (`lugos.context`): `compaction(trigger=..., summarize=..., keep_steps=1, chunk_steps=2, memo={}, media_tokens=MEDIA_TOKENS)`, where `summarize(head, ctx)` is async and returns a `Summary(text=...)`, and a `dict` serves as the memo; `tool_selection(select=..., always=(...), end_on=...)`; `redaction(redact)` and `redact_messages(messages, redact)`, where `redact(text, where)` is a plain function. Put each in `define_agent(middleware=[...])`, redaction last.
- **Rust** ([`lugos-context`](../../rust/context/README.md)): `compaction(CompactionOptions::new(trigger, summarize, 1, 2, memo))`, which returns `config_invalid` for a step count of 0, with `Mutex<HashMap<String, String>>` as a memo and the options' `media_tokens` field (`None` for `MEDIA_TOKENS`); `tool_selection(ToolSelectionOptions::new(select))`, then its `always` and `end_on` fields; `redaction(Arc::new(redact))` and `redact_messages(messages, redact)`, where `redact` is a `Fn(&str, RedactWhere) -> String`. Push each into `AgentOptions::middleware`. A Rust JSON object keeps its keys sorted, so a tool call's redacted input is written with sorted keys, and a head holding a caller object whose keys are not sorted has another memo key than the reference's (divergence D-9).

## Failure cases

- **The summarizer fails.** Its error ends the run with `run.error`. Catch inside `summarize` to keep the run going with a shorter summary of your own.
- **A provider mode that needs a reasoning block first.** Compaction removes the provider data of the kept steps, since a reasoning record is bound to the messages the summary replaced; a provider mode that requires every continuation of a tool loop to start with a reasoning block (the Messages API's legacy manual thinking mode) refuses a compacted request.
- **A cold memo.** After a resume in another process, the summary is written again and may differ: one cache miss, not a wrong request.
- **Invalid options.** `keepSteps` or `chunkSteps` not an integer ≥ 1, or a missing `memo`, throw `LugosConfigError` when the middleware is built.
- **The model calls a hidden tool.** It names a tool it saw earlier in the transcript: the call gets an error result coded `tool_not_offered`, the tool never runs, and the run goes on so that the model can choose again. A name that is not one of the agent's tools gets `unknown_tool`.
- **A recovered durable run.** The offered names are not saved, so after a recovery from a `reply` save point every tool of the agent is accepted for that step's calls. Selection is not an authorization boundary across a recovery: deny the calls a tenant may not make in a `beforeTool` hook.
- **A hook that edits what it may not.** A `prepareModel` hook that changes a system message, or offers a tool the agent lacks or with an edited description, ends the run with `run.error` coded `request_invalid`, before the model call. `toolSelection` and `redaction` never do either.
- **A provider refuses a request with no tool.** Some providers refuse a request with no tool while the history holds tool calls. Keep an `always` name or the end tool when `select` may return nothing.
- **A tool list that changes at every step.** The tools are part of the provider's cached prefix, so each change of the offered tools is a cache miss. Keep the list stable where you can, and change it at the same points as the compaction's cut.
- **A redaction changed mid-run.** It changes messages already sent, which invalidates the provider's prompt cache and any reasoning record bound to them. Redact the same way from the run's first request.
- **Raw content elsewhere.** The transcript, the run and conversation stores, the events streamed to clients and streamed model output keep the raw content: redaction applies to model requests only.

## Next guide

The [otel guide](otel.md) traces each run and model call with OpenTelemetry. Its content is off by default; with `content: 'span'`, give it your redaction function as `redact`.
