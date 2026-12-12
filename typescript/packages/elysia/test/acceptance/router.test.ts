// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The router without Elysia (ADR 0006, amendment 2026-12-12), judged against the plugin: the same
// exchange goes to both, each over its own desk and scripted agents, and the answers must match.
import { readFileSync } from 'node:fs'
import { defineAgent, LugosConfigError } from '@lugos/core'
import { createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { Elysia } from 'elysia'
import { describe, expect, it } from 'vitest'
import { type LugosOptions, lugos } from '../../src/index.ts'
import { aguiRouter } from '../../src/router.ts'
import { newRunBody, ORIGIN, rawRequest, resumeBody } from '../support/client.ts'
import { approvalTool, DAY, FUTURE, type Ran, textTurn, toolTurn } from '../support/runs.ts'

type Serve = (request: Request) => Promise<Response>

/** The options of a fresh application: `writer`, whose `publish` the editor approves. */
function options(prefix?: string) {
  const log: { readonly started: string[]; readonly ran: Ran[] } = { started: [], ran: [] }
  const clock = fixedClock(FUTURE, 0)
  const writer = defineAgent<{ readonly marker: string }>({
    name: 'writer',
    model: fakeModel([toolTurn(['publish']), textTurn('Done.')]),
    tools: [approvalTool('publish', log)],
    budget: { maxSteps: 4 },
    clock,
    ids: sequentialIds('writer-'),
  })
  const served: LugosOptions<{ readonly marker: string }> = {
    agents: { writer },
    start: () => ({ input: 'Publish it.', context: { marker: 'm' } }),
    approvals: {
      desk: createApprovals({ store: memoryApprovalStore(), clock }),
      actor: (request) => request.headers.get('x-actor') ?? new Response(null, { status: 401 }),
      canAnswer: (actor) => actor === 'editor',
      assign: () => ({ assignees: ['editor'], ttlMs: DAY }),
    },
    ...(prefix !== undefined && { prefix }),
  }
  return { log, served }
}

const plugin = (prefix?: string) => {
  const { log, served } = options(prefix)
  const app = new Elysia().use(lugos(served))
  const serve: Serve = (request) => app.handle(request)
  return { log, serve }
}
const router = (prefix?: string) => {
  const { log, served } = options(prefix)
  return { log, serve: aguiRouter(served) }
}

const RUNS = '/agents/writer/runs'
const answerOf = async (response: Response) => ({
  status: response.status,
  type: response.headers.get('content-type'),
  text: await response.text(),
})
const queueOf = (actor?: string) =>
  new Request(`${ORIGIN}/approvals`, {
    headers: actor === undefined ? {} : { 'x-actor': actor },
  })

/** An approval's whole life, refusals included: the answers, in order, and what the tool ran. */
async function exchange({ log, serve }: { log: { readonly ran: Ran[] }; serve: Serve }) {
  const answers: Awaited<ReturnType<typeof answerOf>>[] = []
  const send = async (request: Request) => {
    const answer = await answerOf(await serve(request))
    answers.push(answer)
    return answer.text
  }
  const entry = (id: string, payload: object = { answer: 'approved' }) =>
    resumeBody('r2', [{ interruptId: id, status: 'resolved', payload }])

  await send(rawRequest('/agents/ghost/runs', newRunBody('r0'), { actor: 'author' }))
  await send(rawRequest(RUNS, { messages: 'not AG-UI' }, { actor: 'author' }))
  await send(rawRequest(RUNS, newRunBody('r1'), { actor: 'author' }))
  await send(queueOf())
  const [pending] = JSON.parse(await send(queueOf('editor')))
  const id = String(pending.requestId)
  await send(rawRequest(RUNS, entry(id)))
  await send(rawRequest(RUNS, entry('unknown'), { actor: 'editor' }))
  await send(rawRequest(RUNS, entry(id, { answer: 'maybe' }), { actor: 'editor' }))
  await send(rawRequest(RUNS, entry(id), { actor: 'author' }))
  await send(rawRequest(RUNS, entry(id), { actor: 'editor' }))
  await send(rawRequest(RUNS, entry(id), { actor: 'editor' }))
  return { answers, ran: log.ran }
}

describe('aguiRouter', () => {
  it('given the same runs, resumes, refusals and queue reads sent to the Elysia plugin and to the router, when each answers, then the statuses, content types and bodies are equal and the approved tool runs once', async () => {
    const expected = await exchange(plugin())

    const { answers, ran } = await exchange(router())

    expect(answers).toEqual(expected.answers)
    expect(answers.map(({ status }) => status)).toEqual([
      404, 400, 200, 401, 200, 401, 404, 400, 403, 200, 409,
    ])
    expect(ran).toEqual(expected.ran)
    expect(ran).toHaveLength(1)
  })

  it('given a prefix, encoded agent names, other paths and other methods, when the router receives them, then each name is decoded once, an encoded slash kept as the plugin keeps it, an unknown or undecodable name gets 404 Unknown agent. and anything else 404 Not found.', async () => {
    const agent = (name: string) =>
      defineAgent({ name, model: fakeModel([textTurn('ok')]), budget: { maxSteps: 1 } })
    const served: LugosOptions = {
      agents: { 'x?y': agent('one'), 'a%41': agent('two'), 'a%2Fb': agent('three') },
      start: () => ({ input: 'Hi' }),
      prefix: '/ai',
    }
    const serve = aguiRouter(served)
    const statusOf = async (path: string, method = 'POST') => {
      const body = method === 'GET' ? {} : { body: JSON.stringify(newRunBody('r1')) }
      const headers = { 'content-type': 'application/json' }
      const response = await serve(new Request(`${ORIGIN}${path}`, { method, headers, ...body }))
      const text = await response.text()
      return response.status === 200 ? 200 : `${response.status} ${text}`
    }
    const cases: readonly (readonly [string, string, string | number])[] = [
      ['/ai/agents/x%3Fy/runs?from=page', 'POST', 200],
      ['/ai/agents/a%2541/runs', 'POST', 200],
      ['/ai/agents/a%2Fb/runs', 'POST', 200],
      ['/ai/agents/a%252Fb/runs', 'POST', 200],
      ['/ai/agents/a%2fb/runs', 'POST', '404 Unknown agent.'],
      ['/ai/agents/aA/runs', 'POST', '404 Unknown agent.'],
      ['/ai/agents/%zz/runs', 'POST', '404 Unknown agent.'],
      ['/ai/agents/constructor/runs', 'POST', '404 Unknown agent.'],
      ['/agents/x%3Fy/runs', 'POST', '404 Not found.'],
      ['/aigents/x%3Fy/runs', 'POST', '404 Not found.'],
      ['/ai/agents/a/b/runs', 'POST', '404 Not found.'],
      ['/ai/agents/x%3Fy/runs', 'GET', '404 Not found.'],
      ['/ai/agents/x%3Fy/runs', 'PUT', '404 Not found.'],
      // Without approvals there is no queue.
      ['/ai/approvals', 'GET', '404 Not found.'],
    ]
    for (const [path, method, outcome] of cases) {
      expect([path, method, await statusOf(path, method)]).toEqual([path, method, outcome])
    }
    const app = new Elysia().use(lugos(served))
    const slash = rawRequest('/ai/agents/a%2Fb/runs', newRunBody('r1'), {})
    expect((await app.handle(slash)).status).toBe(200)
  })

  it('given a prefix without its leading slash, or with characters a URL encodes, when a run is posted below it, then the router serves it as the plugin does', async () => {
    const cases: readonly (readonly [string, string])[] = [
      ['ai', '/ai'],
      ['/é', '/%C3%A9'],
      ['/a b', '/a%20b'],
      ['/a%20b', '/a%20b'],
    ]
    for (const [prefix, path] of cases) {
      for (const { serve } of [plugin(prefix), router(prefix)]) {
        const response = await serve(rawRequest(`${path}${RUNS}`, newRunBody('r1'), {}))
        await response.text()
        expect([prefix, response.status]).toEqual([prefix, 200])
      }
    }
  })

  it('given approvals, when the queue path is requested with another method, then the router answers 404 Not found. and never asks for the actor', async () => {
    const { serve } = router()
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const response = await serve(new Request(`${ORIGIN}/approvals`, { method }))
      expect([method, response.status, await response.text()]).toEqual([method, 404, 'Not found.'])
    }
  })

  it('given approvals missing a hook, an onRefusal that is not a function or two agents with one name, when the router is built, then it throws the LugosConfigError the plugin throws', () => {
    const { served } = options()
    const { approvals } = served
    if (approvals === undefined) throw new Error('no approvals')
    const twin = () => defineAgent({ name: 'twin', model: fakeModel([]), budget: { maxSteps: 1 } })
    const { assign: _, ...missing } = approvals
    const builds = [
      // @ts-expect-error a hook is missing: the type refuses it too
      (build: typeof aguiRouter | typeof lugos) => build({ ...served, approvals: missing }),
      (build: typeof aguiRouter | typeof lugos) =>
        // @ts-expect-error onRefusal is a function
        build({ ...served, approvals: { ...approvals, onRefusal: 'log' } }),
      (build: typeof aguiRouter | typeof lugos) =>
        build({ agents: { first: twin(), second: twin() }, start: () => ({}) }),
    ]
    const errorOf = (run: () => unknown) => {
      try {
        run()
      } catch (error) {
        return error
      }
      return undefined
    }
    for (const build of builds) {
      const error = errorOf(() => build(aguiRouter))
      expect(error).toBeInstanceOf(LugosConfigError)
      expect(error).toEqual(errorOf(() => build(lugos)))
    }
  })

  it('given the router entry point, when its modules are followed through their imports, then none imports elysia', () => {
    const seen = new Set<string>()
    const packages = new Set<string>()
    const follow = (url: URL) => {
      if (seen.has(url.href)) return
      seen.add(url.href)
      for (const [, name = ''] of readFileSync(url, 'utf8').matchAll(
        /(?:from|import)\s*\(?\s*'([^']+)'/g,
      )) {
        if (name.startsWith('.')) follow(new URL(name, url))
        else packages.add(name)
      }
    }
    follow(new URL('../../src/router.ts', import.meta.url))
    expect(seen.size).toBeGreaterThan(2)
    expect([...packages].sort()).toEqual(['@lugos/ag-ui', '@lugos/core', '@lugos/hitl'])
  })
})
