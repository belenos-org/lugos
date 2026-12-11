# @lugos/a2a

> **Status: pre-alpha. Version 0.9.0 is on npm; this repository's code is ahead of it.** Milestone M7: `connectA2a` reads a remote A2A 1.0 agent's card once and returns the agent as one lugos tool, over JSON-RPC; a remote task that needs input becomes an interrupt that a resume answers.

**Guide:** [Delegating to a remote agent](https://github.com/belenos-org/lugos/blob/main/docs/guides/a2a.md), a task-oriented walk-through with a complete program.

**Usage tests:** [`test/usage/`](https://github.com/belenos-org/lugos/tree/main/typescript/packages/a2a/test/usage) holds one short, complete program per user task (connect, delegate, handle a failed task, answer a question, approve, stop, credentials, origins), each run offline in CI.

## Purpose

Uses a remote A2A 1.0 agent from a lugos agent, through the official A2A JavaScript SDK (`@a2a-js/sdk` 1.3.0, pinned exactly) over JSON-RPC: the remote agent becomes one lugos tool, a completed remote task or a direct reply becomes the tool's value, and a remote task in `INPUT_REQUIRED` becomes an interrupt answered by a resume ([ADR 0011](../../../docs/decisions/0011-open-responses-and-a2a.md)).

- **Explicit connection.** The caller passes the agent's URL and the `fetch` that reaches it: there is no default agent, no default `fetch` and no environment read, so nothing reaches the network but the caller's URL, and the endpoint origin the caller allows, through the caller's `fetch`. Credentials go in a `headers` callback, read at each request.
- **Read once.** `connectA2a` reads the agent card once and returns the tool; a run never reads the card. A card that cannot be read or is not usable makes `connectA2a` reject with `LugosError` code `a2a_unavailable`.
- **One tool, one blocking message.** Each tool call sends one blocking `SendMessage` and gives the model the reply as a value. Failures are `tool_failed` values, never exceptions.
- **Questions are interrupts.** A remote task in `INPUT_REQUIRED` interrupts the run with a one-field form; the resume sends the human's reply to the same task. Nothing is kept in memory across the interrupt, so the resume can happen in another process.

## Install

Version 0.9.0 is on npm:

```sh
bun add @lugos/a2a
```

## Minimal example

The remote agent here is a short hand-written function: it answers the card at `/.well-known/agent-card.json`, then one `SendMessage` with a completed task. An application passes its platform's `fetch` and the agent's real URL instead.

```ts runnable
import { connectA2a } from '@lugos/a2a'
import { defineAgent } from '@lugos/core'
import { fakeModel } from '@lugos/testing'

// A remote agent written by hand: its card, then one reply to SendMessage.
const card = {
  name: 'Weather Agent', // free text: the tool needs a name of its own
  description: 'Answers questions about the weather.',
  supportedInterfaces: [
    { url: 'http://weather.test/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
  ],
  skills: [{ id: 'forecast', name: 'Forecast', description: 'Gives the forecast for a city.' }],
}
async function weatherAgent(request: Request): Promise<Response> {
  if (request.method === 'GET') return Response.json(card) // /.well-known/agent-card.json
  const { id }: { id: unknown } = await request.json() // a JSON-RPC SendMessage request
  const task = {
    id: 'task-1',
    contextId: 'context-1',
    status: { state: 'TASK_STATE_COMPLETED' },
    artifacts: [{ artifactId: 'forecast', parts: [{ text: 'Sunny in Lyon.' }] }],
  }
  return Response.json({ jsonrpc: '2.0', id, result: { task } })
}

const connection = await connectA2a({
  url: 'http://weather.test',
  fetch: (input, init) => weatherAgent(new Request(input, init)),
  headers: () => ({ authorization: 'Bearer example-token' }), // read at each request
  name: 'weather',
})
console.log(connection.card.endpoint.url) // http://weather.test/a2a
console.log(connection.tool.description)
// Answers questions about the weather.
// Skills:
// - Forecast: Gives the forecast for a city.

const agent = defineAgent({
  name: 'assistant',
  model: fakeModel([
    [
      { type: 'tool-call', callId: 'c1', name: 'weather', input: '{"message":"Weather in Lyon?"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'text-delta', delta: 'It is sunny in Lyon.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ]),
  tools: [connection.tool],
  budget: { maxSteps: 2 },
})
const run = agent.run('What is the weather in Lyon?')
for await (const event of run) {
  if (event.type === 'tool.result') console.log(event.result.output)
  // { text: 'Sunny in Lyon.', taskId: 'task-1', contextId: 'context-1' }
}
const result = await run.result
console.log(result.stopReason, result.output) // end It is sunny in Lyon.
```

## API surface

| Export | What it does |
|---|---|
| `connectA2a(options)` | Reads the agent card once and resolves with `{ tool, card }`. Rejects with `LugosError` code `a2a_unavailable` when the card cannot be read or is not usable, and with `LugosConfigError` for invalid options, an invalid tool name, a reserved header or an endpoint on an origin not allowed |
| `A2aOptions` | The options below |
| `Fetch` | The type of the `fetch` option: `(input, init?) => Promise<Response>` |
| `A2aConnection` | `{ tool: Tool, card: A2aCardInfo }`: one core `Tool`, ready for `defineAgent`, and what the card declares. There is no `close()`: A2A over HTTP has no session |
| `A2aCardInfo` | What lugos read from the card: `name`, `description?`, `version?`, `endpoint` (`{ url, protocolVersion, tenant? }`, the selected interface) and `skills` (`{ name, description? }[]`) |

`A2aOptions`:

| Option | Default | Meaning |
|---|---|---|
| `url` | required | The agent's base URL, a string or a `URL`: the card is read at `<url>/.well-known/agent-card.json` |
| `fetch` | required | The caller's `fetch`, the only way out to the network |
| `headers` | none | `() => Record<string, string>`, read at each request, the card's included, and set on it (credentials) |
| `name` | the card's `name` | The tool's name; it must match `^[a-zA-Z0-9_-]{1,64}$` |
| `origins` | none | Other origins (`scheme://host:port`, no path) the card's endpoint may be on |
| `effect` | `'external'` | The tool's effect |
| `needsApproval` | none | The tool's `needsApproval`: lugos sets no approval policy, the caller does |
| `maxRounds` | `10` | How many times one tool call may ask for input; a positive integer |

## Behaviour

### The connection

- **Where the card is.** A trailing slash is added to the URL's path when it has none, so the card is read at `<url>/.well-known/agent-card.json` whatever the path: `http://agent.test` gives `http://agent.test/.well-known/agent-card.json`, and `https://host.test/agents/weather` gives `https://host.test/agents/weather/.well-known/agent-card.json`.
- **Read once.** The card is read at connection, never during a run. A resume, or a recovery in another process, connects again.
- **Interface selection.** lugos selects the card's first `supportedInterfaces` entry whose `protocolBinding` is `JSONRPC` and whose `protocolVersion` is `1.0` (a patch number such as `1.0.1` is accepted), and gives the SDK a card holding only that interface, so every message goes to the endpoint lugos checked. The SDK sends `A2A-Version: 1.0` and the interface's `tenant`.
- **The endpoint origin.** The selected interface's URL must be on the origin (scheme, host and port) of `url`. Another origin rejects with `LugosConfigError` naming it, before any request to it, unless the caller lists it in `origins`. A card is remote data: without this rule it could send every message, with the caller's credentials, to a host the caller never named.
- **No redirect is followed.** Every request, the card's included, is sent with `redirect: 'error'`, so a redirect to another host cannot carry the body and the credentials past the origin rule. A redirect fails the request: `a2a_unavailable` at connection, `tool_failed` during a tool call.
- **Reserved headers.** A `headers` value named `A2A-Version` or `Content-Type`, in any case, is refused: the SDK sets them. Each read of the callback is checked; the card request reads it first, so `connectA2a` rejects with `LugosConfigError` naming the header, and a later read that returns one ends that tool call with `tool_failed`.
- **`a2a_unavailable`.** `connectA2a` rejects with `LugosError` code `a2a_unavailable` when the card cannot be fetched (a rejected `fetch`, a non-2xx status, a redirect), is not a JSON object with a non-empty string `name`, has no `supportedInterfaces` array, has no JSON-RPC interface at 1.0, or selects an interface whose `url` is not absolute. A skill without a non-empty `name` is skipped.
- **The tool's name** is `name` when given, else the card's `name`; a name outside `^[a-zA-Z0-9_-]{1,64}$` rejects with `LugosConfigError` naming it. lugos never rewrites a name: a card name in free text, such as `Weather Agent`, needs the `name` option.
- **The tool's description** is the card's description followed by `Skills:` and one line per skill, `- <name>: <description>`. One tool stands for the whole agent: A2A skills have no input schema and no request field selects one.
- **Input.** The tool's input schema is `{ message: string }`, no other property. There is no `validate`: `execute` checks the input itself, and an input that is not an object with a string `message` gives `input_invalid` and sends nothing.
- **Effect.** A2A declares no effect hints, so the tool is `external` and not idempotent, the strictest lugos effect, which the examples gate behind approval. `effect` overrides it; there is no idempotency option, since deduplication by `messageId` is only allowed of servers, not required.

### A tool call

- **One blocking `SendMessage`.** `execute` sends `{ messageId: '<idempotencyKey>:<round>', role: 'ROLE_USER', parts: [{ text: message }] }`, round 0 for the first message, blocking, with the run's signal. It checks the signal before sending. Nothing is polled, streamed or subscribed to.
- **The value.** A direct message reply, or a task in `TASK_STATE_COMPLETED`, is the tool's value, untrusted content in the `tool` part:

  ```ts
  type Value = {
    text: string // the text parts, in order, joined with '\n' ('' when none)
    data?: unknown[] // the data parts' values, in order
    files?: { filename?: string; mediaType?: string; url?: string; bytes?: number }[]
    // url parts by reference; raw parts by their decoded size only, never their bytes
    taskId?: string // for a task
    contextId?: string // for a task
  }
  ```

  The parts are the message's for a direct reply; for a task, those of its artifacts in order, or those of its status message when it has no artifact. A caller that needs raw bytes calls the agent itself.
- **Failures are `tool_failed` values**, with a message naming the state or the error and the agent's status text when there is one: a task in `FAILED`, `REJECTED`, `CANCELED` or `AUTH_REQUIRED` (credentials come through `headers`, not from a human); a task still `SUBMITTED` or `WORKING`, with its `taskId`; an A2A or JSON-RPC error, an HTTP error or a `fetch` rejection. The run continues to its next step.
- **Abort.** The run's signal aborts the request and the run ends `aborted`. **No `CancelTask` is sent**, even when the task is known: the remote task may keep running.

### Questions (`INPUT_REQUIRED`)

- **A returned ask.** A task in `TASK_STATE_INPUT_REQUIRED` interrupts the run with an elicitation `{ message, requestedSchema }`: `message` is the text of the task's status message, or `The remote agent <tool name> needs more input.` when it has none (non-text parts are not shown); `requestedSchema` is the one-field form `{ type: 'object', properties: { reply: { type: 'string', title: 'Reply' } }, required: ['reply'] }`.
- **The carry.** The request's `carry` is `{ taskId, contextId, round }`, `round` being the next message's round (1 after the first ask). It is stored with the run's state and never reaches a client.
- **Which agent asks.** The message is the remote agent's own text, untrusted. The only mark of the asking agent is the tool call in the request (`call.name`): show it next to the question.
- **The resume.** Approved with `content: { reply }`, the same tool call runs again and sends `{ messageId: '<idempotencyKey>:<round>', taskId, contextId, role: 'ROLE_USER', parts: [{ text: reply }] }` to the same task. Its reply maps as above, and another `INPUT_REQUIRED` is another ask. An answer that is not an object holding only a string `reply` gives `input_invalid`, and a carry that is not `{ taskId: string, contextId: string, round: integer ≥ 1 }` gives `tool_failed`; neither sends anything (both come from a stored state the desk may not have written).
- **`maxRounds`.** A tool call asks at most `maxRounds` times; the next `INPUT_REQUIRED` ends it with `tool_failed`.
- **A denied ask** ends the tool call `denied` and the model receives the denial. The remote agent is not told: its task stays in `INPUT_REQUIRED` until it expires it. A late answer may meet a purged task: the agent's error comes back as `tool_failed`.
- **After a crash.** A durable run journals the tool like any `external` tool. A process that dies during a message leaves its outcome unknown: the recovery interrupts with an unknown-outcome request (`@lugos/hitl`). Approved, the tool call starts over at round 0, without the reply, with the same `messageId` `<idempotencyKey>:0` as the first message, since the key is stable across recovery. An agent that deduplicates by `messageId` creates no second task; one that does not may, and the human may be asked the question again.

```ts runnable
import { connectA2a } from '@lugos/a2a'
import { defineAgent, type SerializedRunState, type Tool } from '@lugos/core'
import { fakeModel } from '@lugos/testing'

const card = {
  name: 'booking',
  supportedInterfaces: [
    { url: 'http://booking.test/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
  ],
}
// The remote agent asks for the city first, then completes the same task.
async function bookingAgent(request: Request): Promise<Response> {
  if (request.method === 'GET') return Response.json(card)
  const { id, params }: { id: unknown; params: { message: { taskId?: string } } } =
    await request.json()
  const asks = params.message.taskId === undefined
  const task = {
    id: 'task-1',
    contextId: 'context-1',
    status: asks
      ? {
          state: 'TASK_STATE_INPUT_REQUIRED',
          message: { messageId: 'q1', role: 'ROLE_AGENT', parts: [{ text: 'Which city?' }] },
        }
      : { state: 'TASK_STATE_COMPLETED' },
    artifacts: asks ? [] : [{ artifactId: 'booking', parts: [{ text: 'Booked in Lyon.' }] }],
  }
  return Response.json({ jsonrpc: '2.0', id, result: { task } })
}
const connect = () =>
  connectA2a({
    url: 'http://booking.test',
    fetch: (input, init) => bookingAgent(new Request(input, init)),
  })
const assistant = (tool: Tool, reply: 'call' | 'text') =>
  defineAgent({
    name: 'assistant',
    model: fakeModel([
      reply === 'call'
        ? [
            { type: 'tool-call', callId: 'c1', name: 'booking', input: '{"message":"Book a room."}' },
            { type: 'finish', finishReason: { unified: 'tool-calls' } },
          ]
        : [
            { type: 'text-delta', delta: 'Booked.' },
            { type: 'finish', finishReason: { unified: 'stop' } },
          ],
    ]),
    tools: [tool],
    budget: { maxSteps: 2 },
  })

// The remote task asks; the run interrupts, and its state is stored.
const asked = await assistant((await connect()).tool, 'call').run('Book me a room.').result
const saved = JSON.stringify(asked.state)

// Later, maybe in another process: connect again, and resume with the human's reply.
const state: SerializedRunState = JSON.parse(saved)
const [question] = state.approvals
console.log(question?.call?.name, question?.elicitation?.message) // booking Which city?
const result = await assistant((await connect()).tool, 'text').run(undefined, {
  resume: state,
  approvals: { [question?.requestId ?? '']: { answer: 'approved', content: { reply: 'Lyon' } } },
}).result
console.log(result.stopReason, result.output) // end Booked.
```

## What to know before using it

- **Everything from the remote agent is untrusted content.** Values reach the model in `tool` parts. The tool's description is built from the card's text and reaches the model as a tool definition, which is neither a `user` nor a `tool` part: instructions planted there are not contained by that rule. Replace it by wrapping the tool: `{ ...connection.tool, description }`.
- **Node and Bun only.** The SDK decodes raw parts with Node's `Buffer`, so the package does not run on a runtime without it.
- **Long tasks.** A blocking request that a proxy or the agent times out comes back as `tool_failed` (a task still `WORKING`, or an HTTP error). The run's signal and your `fetch` bound how long a tool call waits.
- **Response size is yours to cap.** lugos and the SDK read each reply whole, and the reply goes to the next model call as the agent sent it: lugos sets no size limit. Cap it in the `fetch` you pass, with a body that fails past your limit, as the `capped` wrapper of the [`@lugos/mcp` README](https://github.com/belenos-org/lugos/blob/main/typescript/packages/mcp/README.md#capping-responses) does; the tool call then ends `tool_failed` and the model receives the short error instead.
- **The SDK may write to the console** on its own (an unparsable server-sent event, which lugos never asks for). It sends nothing anywhere, and the console cannot be injected.

## Non-goals

- No default agent, no default `fetch`, no environment read: the caller passes the URL and the `fetch`.
- No HTTP+JSON or gRPC binding, A2A 1.0 only (no 0.3 compatibility).
- No streaming, polling, `GetTask`, `SubscribeToTask` or push notifications, and no `CancelTask`.
- No signed or extended cards, no data or file parts from the model, no model-chosen `contextId`, and no `AUTH_REQUIRED` as a question.
- No re-attaching to a remote task after a crash.
- No telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
