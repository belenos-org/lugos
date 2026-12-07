// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: keep a conversation across AG-UI runs. Give the handler a `ConversationStore` and let
// `start` name the run's conversation with an id of your own, derived from the signed-in user
// and the thread, never from the client's `threadId` alone. A new run loads the last exchanges
// before its first step and appends its own when it ends; a resume appends to the conversation
// of the run it resumes. The README describes it (packages/ag-ui/README.md, "Conversations").
import { type AguiStartContext, aguiHandler, type InterruptEvent } from '@lugos/ag-ui'
import {
  type ConversationStore,
  defineAgent,
  type ModelRequest,
  type ModelStreamPart,
  type Tool,
} from '@lugos/core'
import { fakeModel, memoryConversationStore } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const answer = (text: string): ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  { type: 'finish', finishReason: { unified: 'stop' } },
]

/** A store that logs each load and append, over the in-memory store of @lugos/testing. */
function loggedStore() {
  const inner = memoryConversationStore()
  const calls: unknown[] = []
  const store: ConversationStore = {
    load: (id, query) => {
      calls.push(['load', id, query])
      return inner.load(id, query)
    },
    append: (id, exchange) => {
      calls.push(['append', id, { input: exchange.input, output: exchange.output }])
      return inner.append(id, exchange)
    },
  }
  return { store, calls, inner }
}

/** A request from `user` on `threadId`, with one user message. */
const posted = (
  user: string | null,
  threadId: string,
  runId: string,
  text: string,
  resume?: unknown,
) =>
  new Request('http://localhost/agents/assistant/runs', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(user === null ? {} : { 'x-user': user }) },
    body: JSON.stringify({
      threadId,
      runId,
      messages: [{ id: `m-${runId}`, role: 'user', content: text }],
      ...(resume === undefined ? {} : { resume }),
    }),
  })

/**
 * `start` as an application writes it: the last user message as input, and the conversation of
 * this user on this thread, encoded without ambiguity. An anonymous visitor gets no history.
 */
const start = ({ request, body }: AguiStartContext) => {
  const last = body.messages.at(-1)
  const user = request.headers.get('x-user')
  return {
    input: typeof last?.content === 'string' ? last.content : '',
    ...(user === null ? {} : { conversationId: JSON.stringify([user, body.threadId]) }),
  }
}

/** The role and text of each message a model call received. */
const transcript = (request: ModelRequest | undefined) =>
  (request?.messages ?? []).flatMap((message) =>
    typeof message.content === 'string'
      ? [`${message.role}: ${message.content}`]
      : message.content.flatMap((part) =>
          part.type === 'text' ? [`${message.role}: ${part.text}`] : [],
        ),
  )

describe('keeping a conversation across runs', () => {
  it("given a handler with a conversation store and a start hook that names each user's conversation, when the same user asks twice on a thread, then the second model call sees the first exchange, and another thread or an anonymous visitor starts afresh", async () => {
    const { store, calls } = loggedStore()
    const model = fakeModel([
      answer('Lyon.'),
      answer('About 520,000.'),
      answer('Hi.'),
      answer('Hi.'),
    ])
    const handle = aguiHandler({
      agent: defineAgent({ name: 'assistant', model, budget: { maxSteps: 2 } }),
      start,
      conversations: store,
    })
    const ada = JSON.stringify(['ada', 'thread-1'])

    for (const request of [
      posted('ada', 'thread-1', 'run-1', 'Where is lugos from?'),
      posted('ada', 'thread-1', 'run-2', 'How many people live there?'),
      posted('ada', 'thread-2', 'run-3', 'Hello'),
      posted(null, 'thread-1', 'run-4', 'Hello'),
    ]) {
      expect(await (await handle(request)).text()).toContain('"type":"RUN_FINISHED"')
    }

    expect(transcript(model.requests[1])).toEqual([
      'user: Where is lugos from?',
      'assistant: Lyon.',
      'user: How many people live there?',
    ])
    expect(transcript(model.requests[2])).toEqual(['user: Hello'])
    expect(transcript(model.requests[3])).toEqual(['user: Hello'])
    // Without a conversationId the store is never called, whatever the client's threadId.
    expect(calls).toEqual([
      ['load', ada, { last: 10 }],
      ['append', ada, { input: 'Where is lugos from?', output: 'Lyon.' }],
      ['load', ada, { last: 10 }],
      ['append', ada, { input: 'How many people live there?', output: 'About 520,000.' }],
      ['load', JSON.stringify(['ada', 'thread-2']), { last: 10 }],
      ['append', JSON.stringify(['ada', 'thread-2']), { input: 'Hello', output: 'Hi.' }],
    ])
  })

  it("given a run that paused on an approval, when a resume hook passes on start's answer with another conversation id, then the resumed run still appends to the conversation of the run it resumes and to no other", async () => {
    const { store, calls, inner } = loggedStore()
    const publish: Tool = {
      name: 'publish',
      description: 'Publishes the draft.',
      inputSchema: { type: 'object' },
      effect: 'write',
      needsApproval: true,
      execute: () => ({ published: true }),
    }
    const paused: InterruptEvent[] = []
    const options = {
      agent: defineAgent({
        name: 'assistant',
        model: fakeModel([
          [
            { type: 'tool-call', callId: 'call-1', name: 'publish', input: '{}' },
            { type: 'finish', finishReason: { unified: 'tool-calls' } },
          ],
          answer('Published.'),
        ]),
        tools: [publish],
        budget: { maxSteps: 4 },
      }),
      start,
      conversations: store,
      interrupts: (events: readonly InterruptEvent[]) => {
        paused.push(...events)
        return {}
      },
    }
    await (await aguiHandler(options)(posted('ada', 'thread-1', 'run-1', 'Publish'))).text()
    const [event] = paused
    if (event === undefined) throw new Error('the run did not pause')
    const handle = aguiHandler({
      ...options,
      // A resume never takes a conversationId: the stored run carries its conversation.
      resume: ({ request, body }) => ({
        ...start({ request, body, resuming: true }),
        resume: event.state,
        approvals: { [event.request.requestId]: { answer: 'approved' } },
      }),
    })

    const resumed = await handle(
      posted('ada', 'thread-other', 'run-2', 'Publish', [
        { interruptId: event.request.requestId, status: 'resolved' },
      ]),
    )

    expect(await resumed.text()).toContain('"result":"Published."')
    const ada = JSON.stringify(['ada', 'thread-1'])
    expect(calls).toEqual([
      ['load', ada, { last: 10 }],
      ['append', ada, { input: 'Publish', output: 'Published.' }],
    ])
    expect(await inner.load(JSON.stringify(['ada', 'thread-other']), { last: 10 })).toEqual([])
  })
})
