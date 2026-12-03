# Guide: select tools and redact model requests with `@lugos/context`

This guide offers a helpdesk assistant only the tools each step needs, and keeps customers' e-mail addresses out of what its model calls send. The reference for every option is the [`@lugos/context` README](../../packages/context/README.md).

## The problem

A helpdesk assistant has a search tool, a tool that opens tickets and a help tool. While the user is asking a question, the team wants the model to see only the search and help tools: fewer tools mean fewer wrong calls and a shorter request. The assistant also reads customer records, which hold e-mail addresses, and the team's policy is that no address leaves the process toward the model provider; the run's own transcript, used for audits and evaluations, must keep everything.

`@lugos/context` gives two middlewares over the core's `prepareModel` hook, which rewrites the request a model call sends, never the transcript. `toolSelection({ select })` calls your `select` at each step and hides the tools it does not name; a hidden tool the model calls anyway is refused with `tool_not_offered`. `redaction(redact)` applies your function to each user text, assistant text, tool call input and tool result of the request. There is no default rule and no detector: both are yours.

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

## Failure cases

- **The model calls a hidden tool.** It names a tool it saw earlier in the transcript: the call gets an error result coded `tool_not_offered`, the tool never runs, and the run goes on so that the model can choose again. A name that is not one of the agent's tools gets `unknown_tool`.
- **A recovered durable run.** The offered names are not saved, so after a recovery from a `reply` save point every tool of the agent is accepted for that step's calls. Selection is not an authorization boundary across a recovery: deny the calls a tenant may not make in a `beforeTool` hook.
- **A hook that edits what it may not.** A `prepareModel` hook that changes a system message, or offers a tool the agent lacks or with an edited description, ends the run with `run.error` coded `request_invalid`, before the model call. `toolSelection` and `redaction` never do either.
- **A provider refuses a request with no tool.** Some providers refuse a request with no tool while the history holds tool calls. Keep an `always` name or the end tool when `select` may return nothing.
- **A redaction changed mid-run.** It changes messages already sent, which invalidates the provider's prompt cache and any reasoning record bound to them. Redact the same way from the run's first request.
- **Raw content elsewhere.** The transcript, the run and conversation stores, the events streamed to clients and streamed model output keep the raw content: redaction applies to model requests only.

## Next guide

The [otel guide](otel.md) traces each run and model call with OpenTelemetry. Its content is off by default; a run that records content records it as the run saw it, not as redacted for the model.
