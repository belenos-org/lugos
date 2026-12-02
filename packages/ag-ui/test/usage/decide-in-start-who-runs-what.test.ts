// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: decide in `start` who may run what. `start` sees the request and its checked body and
// returns the run's input, the caller's `context` for tools, and optionally a per-run `model`;
// or a `Response` that is sent as is. The guide shows a 401 for a visitor without a session
// (docs/guides/ag-ui.md, "The steps", 2); this file shows the context, the per-run model, and
// what the client gets when `start` throws or gives no input.
import {
  type AguiHandlerOptions,
  type AguiStart,
  type AguiStartContext,
  type Awaitable,
  aguiHandler,
} from '@lugos/ag-ui'
import { defineAgent, type Tool } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

/** What the application knows about the signed-in user; lugos passes it through, unread. */
type Session = { readonly user: string }

const post = (handle: (request: Request) => Promise<Response>, user?: string) =>
  handle(
    new Request('http://localhost/agents/orders/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(user ? { 'x-user': user } : {}) },
      body: JSON.stringify({
        threadId: 'thread-1',
        runId: 'run-1',
        messages: [{ id: 'm1', role: 'user', content: 'Where is my order?' }],
        tools: [{ name: 'client_tool', description: 'CLIENT-TOOL', parameters: {} }],
        state: { note: 'CLIENT-STATE' },
        forwardedProps: { locale: 'fr' },
      }),
    }),
  )

describe('deciding in start who runs what', () => {
  it("given a start hook that reads the user from the request and the locale from the body, when a user posts a question, then the tools receive start's context, the run uses start's model, and the client's tools and state never reach the model", async () => {
    const contexts: Session[] = []
    const orders: Tool<unknown, Session> = {
      name: 'orders',
      description: "Lists the user's orders.",
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: (_input, ctx) => {
        contexts.push(ctx.context)
        return { orders: ['#42 shipped'] }
      },
    }
    const perRun = fakeModel([
      [
        { type: 'tool-call', callId: 'call-1', name: 'orders', input: '{}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: 'Order #42 has shipped.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ])
    const locales: unknown[] = []
    const handle = aguiHandler<Session>({
      agent: defineAgent<Session>({
        name: 'orders',
        model: fakeModel([]), // never called: start gives a model for each run
        tools: [orders],
        budget: { maxSteps: 4 },
      }),
      start: ({ request, body }) => {
        const user = request.headers.get('x-user')
        if (user === null) return new Response(null, { status: 401 })
        // Keys lugos does not check, such as forwardedProps, reach start and nothing else.
        locales.push(body.forwardedProps)
        return { input: 'Where is my order?', context: { user }, model: perRun }
      },
    })

    const text = await (await post(handle, 'ada')).text()

    expect(text).toContain('"result":"Order #42 has shipped."')
    expect(contexts).toEqual([{ user: 'ada' }])
    expect(locales).toEqual([{ locale: 'fr' }])
    expect(perRun.requests).toHaveLength(2)
    const sent = JSON.stringify(perRun.requests.map(({ signal: _signal, ...request }) => request))
    expect(sent).not.toContain('CLIENT-TOOL')
    expect(sent).not.toContain('CLIENT-STATE')
    expect((await post(handle)).status).toBe(401)
  })

  it('given a start hook that throws or gives no input, when a request comes in, then the client gets a generic 500 or a 400 and no model call is made', async () => {
    const model = fakeModel([])
    const agent = defineAgent({ name: 'orders', model, budget: { maxSteps: 2 } })
    const throwing = aguiHandler({
      agent,
      start: () => {
        throw new Error('SECRET: the session store is down')
      },
    })
    const empty = aguiHandler({ agent, start: () => ({}) })

    const failed = await post(throwing, 'ada')
    expect(failed.status).toBe(500)
    expect(await failed.text()).not.toContain('SECRET')
    expect((await post(empty, 'ada')).status).toBe(400)
    expect(model.requests).toEqual([])
  })

  it('given the types of the start hook, when an application writes one, then it may be async, sees whether it resumes, and must give a string input', () => {
    type Start = AguiHandlerOptions<Session>['start']
    expectTypeOf<Parameters<Start>[0]>().toEqualTypeOf<AguiStartContext>()
    expectTypeOf<AguiStartContext['resuming']>().toEqualTypeOf<boolean>()
    expectTypeOf<ReturnType<Start>>().toEqualTypeOf<Awaitable<Response | AguiStart<Session>>>()
    expectTypeOf<Awaitable<number>>().toEqualTypeOf<number | Promise<number>>()

    const asynchronous: Start = async () => ({ input: 'Hi', context: { user: 'ada' } })
    // @ts-expect-error The input becomes a user message: a string, never an object.
    const wrong: Start = () => ({ input: { text: 'Hi' } })
    // @ts-expect-error The context has the agent's Context type.
    const mistyped: Start = () => ({ input: 'Hi', context: { id: 7 } })
    expect([asynchronous, wrong, mistyped]).toHaveLength(3)
  })
})
