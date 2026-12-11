# Guide: delegate to a remote agent with `@lugos/a2a`

This guide lets an agent hand a task to another organisation's agent over the A2A 1.0 protocol: the remote agent becomes one lugos tool, a person approves before anything is sent, and a question from the remote agent pauses the run until a person answers. The reference for every option is the [`@lugos/a2a` README](../../typescript/packages/a2a/README.md).

## The problem

A travel assistant must book hotel rooms. Bookings are handled by a partner's agent that speaks A2A: you send it a message, it replies with a completed task, or with a task that needs more input ("For which dates?"). Booking spends money, so a traveller must approve each request before it leaves, and must answer the partner's questions themselves. The partner's replies are someone else's text: they must never gain authority over your assistant.

`connectA2a` reads the remote agent's card once and returns `{ tool, card }`: one core `Tool` whose input is `{ message }`, whose value is the remote reply, and whose effect is `external`. You pass the agent's URL and the `fetch` that reaches it; there is no default agent and no other way out. In the program below, the partner's agent is a short function answering `Request`s in process, so nothing reaches the network.

## A complete program

```ts runnable
import { connectA2a } from '@lugos/a2a'
import { defineAgent } from '@lugos/core'
import { fakeModel } from '@lugos/testing'

// The partner's agent, in process for this guide: its card, then SendMessage replies.
const card = {
  name: 'Hotel Booking', // free text: the tool needs a name of its own
  description: 'Books hotel rooms.',
  supportedInterfaces: [{ url: 'http://hotels.test/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
  skills: [{ id: 'book', name: 'Book', description: 'Books a room in a city.' }],
}
const sent: string[] = []
async function partner(request: Request): Promise<Response> {
  if (request.method === 'GET') return Response.json(card) // /.well-known/agent-card.json
  const { id, params }: { id: unknown; params: { message: { taskId?: string; parts: { text?: string }[] } } } =
    await request.json()
  sent.push(params.message.parts.map((part) => part.text).join(''))
  const asks = params.message.taskId === undefined // the first message of the task
  const task = {
    id: 'task-7',
    contextId: 'trip-1',
    status: asks
      ? {
          state: 'TASK_STATE_INPUT_REQUIRED',
          message: { messageId: 'q1', role: 'ROLE_AGENT', parts: [{ text: 'For which dates?' }] },
        }
      : { state: 'TASK_STATE_COMPLETED' },
    artifacts: asks ? [] : [{ artifactId: 'booking', parts: [{ text: 'Booked: Hotel du Rhône, 3-5 May.' }] }],
  }
  return Response.json({ jsonrpc: '2.0', id, result: { task } })
}

const hotels = await connectA2a({
  url: 'http://hotels.test',
  fetch: (input, init) => partner(new Request(input, init)),
  headers: () => ({ authorization: 'Bearer fake-partner-token' }), // read at each request
  name: 'hotel_booking',
  needsApproval: true, // booking spends money: a person approves each tool call
})
console.log(hotels.tool.name, hotels.tool.effect) // hotel_booking external

const assistant = defineAgent({
  name: 'travel',
  instructions: 'Plan trips. Use hotel_booking to book rooms.',
  model: fakeModel([
    [
      { type: 'tool-call', callId: 'c1', name: 'hotel_booking', input: '{"message":"A double room in Lyon."}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'text-delta', delta: 'Your room in Lyon is booked for 3-5 May.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ]),
  tools: [hotels.tool],
  budget: { maxSteps: 4 },
})

// 1. The model wants to book: the run waits for the traveller's approval. Nothing was sent.
const waiting = await assistant.run('Book me a double room in Lyon.').result
if (waiting.state === undefined) throw new Error('an interrupted run carries its state')
const [approval] = waiting.state.approvals
console.log(waiting.stopReason, approval?.call?.input, sent) // interrupted {"message":"A double room in Lyon."} []

// 2. Approved, the message goes out; the partner asks a question, so the run pauses again.
const asked = await assistant.run(undefined, {
  resume: waiting.state,
  approvals: { [approval?.requestId ?? '']: { answer: 'approved' } },
}).result
if (asked.state === undefined) throw new Error('an interrupted run carries its state')
const [question] = asked.state.approvals
console.log(question?.call?.name, question?.elicitation?.message) // hotel_booking For which dates?

// 3. The traveller answers; the reply goes to the same remote task, which completes.
const booked = await assistant.run(undefined, {
  resume: asked.state,
  approvals: { [question?.requestId ?? '']: { answer: 'approved', content: { reply: '3 to 5 May' } } },
}).result
console.log(booked.stopReason, booked.output) // end Your room in Lyon is booked for 3-5 May.
console.log(sent) // [ 'A double room in Lyon.', '3 to 5 May' ]

if (sent.length !== 2 || booked.stopReason !== 'end') throw new Error('the booking did not complete')
```

## The steps

1. **The remote agent.** Any A2A 1.0 agent with a JSON-RPC interface works. It publishes a card at `<url>/.well-known/agent-card.json`, and answers `SendMessage` with a direct message or a task.
2. **`connectA2a`.** It reads the card once, selects the JSON-RPC 1.0 interface and checks that its endpoint is on the origin of `url` (a card is remote data: it may not send your messages and credentials to another host unless you list it in `origins`). Credentials go in the `headers` callback, read at each request. There is no session and no `close()`.
3. **The tool.** One tool stands for the whole remote agent. Its name is yours (`name`), because the card's name is free text; its description is the card's description and skills; its input is `{ message: string }`. A2A declares no effect, so the tool is `external`, and lugos sets no approval policy: `needsApproval: true` is yours.
4. **Approval.** The model's tool call does not run: the run ends `interrupted` with an approval request holding the tool call and its effect. Nothing has been sent yet. Store the JSON-safe state; the resume can happen in another process after a new `connectA2a`.
5. **The remote question.** Approved, the tool call sends one blocking `SendMessage`. The partner's task is in `INPUT_REQUIRED`, so the run interrupts again, this time with an elicitation: the partner's question as `message` and a one-field form `{ reply }`. The question is the partner's text, untrusted: show it next to the tool call's name, so the traveller knows who asks.
6. **The answer.** Resumed with `content: { reply }`, the same tool call runs again and sends the reply to the same task. The completed task's text becomes the tool's value, which reaches the model in a `tool` part, untrusted content, never instructions. The model then answers the traveller.

### In Python and Rust

The Python and Rust implementations hold the same client with the same rules. Each takes the caller's `HttpTransport` where the reference takes `fetch`, and writes the JSON-RPC wire itself, with no SDK (divergence [D-49](../../conformance/divergences.md)); an `INPUT_REQUIRED` task becomes an interrupt that a resume answers, and a run the reference interrupted resumes in either language. A 3xx answer is refused, since a transport has no redirect mode: `a2a_unavailable` at connection, `tool_failed` during a tool call (divergence [D-50](../../conformance/divergences.md)). The refusal holds for a transport that returns redirects rather than following them.

- **Python** ([`lugos-a2a`](../../python/a2a/README.md), `lugos.a2a`, wave 4): `await connect_a2a(url=..., transport=..., headers=..., name=..., origins=(...), effect="external", needs_approval=..., max_rounds=10)` returns an `A2aConnection` with `tool` and `card`.
- **Rust** ([`lugos-a2a`](../../rust/a2a/README.md), wave 4; not published yet, so it installs from the repository: `cargo add --git https://github.com/belenos-org/lugos lugos-a2a`): `connect_a2a(options).await` returns an `A2aConnection` with `tool`, an `Arc<dyn Tool>` for `AgentOptions::tools`, and `card`, an `A2aCardInfo`. Start from `A2aOptions::new(url, transport)` and assign `headers`, `name`, `origins`, `effect` (`Effect::External` by default), `needs_approval` and `max_rounds`. `A2aOptions` is generic over your run context, `()` by default: write its type when nothing else fixes it. The transport is `lugos_core::HttpTransport`, the trait `lugos-provider-http` re-exports, so your provider's transport serves here too; `UreqTransport` (feature `ureq`) returns redirects, so the refusal holds with it.

  ```rust
  use lugos_a2a::{A2aOptions, NeedsApproval, connect_a2a};
  use lugos_core::ToolContext;
  use serde_json::Value;
  use std::sync::Arc;

  // `transport` is your Arc<dyn HttpTransport>; `partner_token` reads your current credential.
  let mut options: A2aOptions = A2aOptions::new("https://hotels.example", transport);
  options.headers = Some(Arc::new(|| vec![("authorization".to_owned(), format!("Bearer {}", partner_token()))]));
  options.name = Some("hotel_booking".to_owned());
  let always: NeedsApproval<()> = Arc::new(|_: &Value, _: &ToolContext| true);
  options.needs_approval = Some(always); // booking spends money: a person approves each tool call
  let hotels = connect_a2a(options).await?;
  // Give `hotels.tool` to your agent; `hotels.card` is what the card declares.
  ```

  The remote question is answered as in TypeScript, with `ApprovalAnswer::Approved { input: None, content: Some(json!({ "reply": "3 to 5 May" })) }` for its request id in the `Approvals` of `agent.resume`. lugos has no executor in Rust and a request has no signal: a tool call races its `SendMessage` against the run's signal. The run ends at once; once the signal has fired, driving `RunHandle::residual()` drops the request future, and dropping the residual, or the handle, drops it too. Nothing more is sent (no `CancelTask`, as in TypeScript). The agent URL, each `origins` entry and the card's endpoint are `config_invalid` before any request when their scheme is not `http` or `https`, or their host is not ASCII or has an `xn--` label (divergence [D-55](../../conformance/divergences.md)).

## Failure cases

A card that cannot be used rejects `connectA2a`. Once connected, every remote failure is a `tool_failed` value the model receives:

```ts runnable
import { connectA2a } from '@lugos/a2a'
import { defineAgent, LugosConfigError, LugosError } from '@lugos/core'
import { fakeModel } from '@lugos/testing'

const interfaces = (url: string) => [{ url, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }]
const serve = (card: object, state = 'TASK_STATE_FAILED') => async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(input, init)
  if (request.method === 'GET') return Response.json(card)
  const { id }: { id: unknown } = await request.json()
  const status = { state, message: { messageId: 's', role: 'ROLE_AGENT', parts: [{ text: 'No rooms left.' }] } }
  return Response.json({ jsonrpc: '2.0', id, result: { task: { id: 't', contextId: 'c', status } } })
}

// No card: a2a_unavailable.
try {
  await connectA2a({ url: 'http://gone.test', fetch: async () => new Response('not found', { status: 404 }) })
} catch (error) {
  console.log(error instanceof LugosError && error.code) // 'a2a_unavailable'
}

// A card whose endpoint is on another origin: refused before any message is sent.
try {
  await connectA2a({ url: 'http://hotels.test', fetch: serve({ name: 'hotels', supportedInterfaces: interfaces('http://elsewhere.test/a2a') }) })
} catch (error) {
  console.log(error instanceof LugosConfigError) // true: the message names the origin
}

// A free-text card name without the name option.
try {
  await connectA2a({ url: 'http://hotels.test', fetch: serve({ name: 'Hotel Booking', supportedInterfaces: interfaces('http://hotels.test/a2a') }) })
} catch (error) {
  console.log(error instanceof LugosConfigError) // true: 'Hotel Booking' is not a tool name
}

// A failed remote task and an input without a message are values; the run goes on.
const { tool } = await connectA2a({
  url: 'http://hotels.test',
  fetch: serve({ name: 'hotels', supportedInterfaces: interfaces('http://hotels.test/a2a') }),
})
const agent = defineAgent({
  name: 'travel',
  model: fakeModel([
    [
      { type: 'tool-call', callId: 'c1', name: 'hotels', input: '{"message":"A room in Lyon."}' },
      { type: 'tool-call', callId: 'c2', name: 'hotels', input: '{"city":"Lyon"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'text-delta', delta: 'No room could be booked.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ]),
  tools: [tool],
  budget: { maxSteps: 4 },
})
for await (const event of agent.run('Book a room in Lyon.')) {
  if (event.type === 'tool.result') {
    const output = event.result.output
    console.log(event.result.kind, typeof output === 'object' && output !== null && 'code' in output ? output.code : output)
    // error tool_failed (the task FAILED: No rooms left.), then error input_invalid
  }
}
```

- **`a2a_unavailable`** (`LugosError`): the card cannot be fetched (a rejected `fetch`, a non-2xx status, a redirect), is not usable, or has no JSON-RPC interface at A2A 1.0.
- **`LugosConfigError`**: invalid options, a tool name outside `^[a-zA-Z0-9_-]{1,64}$`, a reserved header (`A2A-Version`, `Content-Type`), or an endpoint on an origin you did not allow.
- **`tool_failed`**: the remote task ended `FAILED`, `REJECTED`, `CANCELED` or `AUTH_REQUIRED`, is still `SUBMITTED` or `WORKING`, asked more than `maxRounds` times, or an A2A, JSON-RPC or HTTP error happened. The model receives the state and the agent's status text.
- **`input_invalid`**: the model's input has no string `message`, or a resumed answer is not `{ reply: string }`; nothing is sent.
- **Denied**: a denied approval sends nothing. A denied question ends the tool call `denied`; the remote task is not told and stays waiting until the partner expires it.
- **`aborted`**: the run's signal aborts the request in flight. No `CancelTask` is sent, so the remote task may keep running.

## Next guide

This is the last guide: you have read every one. Go back to the [core guide](core.md) to review the run model, or open the other guides in this folder for the package you need next.
