// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A run is posted as `application/json` (ADR 0006, amendment 2026-12-12): a page on another site
// cannot start or resume a run with the user's cookies unless a CORS preflight allows it.
import { defineAgent } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { aguiHandler } from '../../src/index.ts'
import { runBody } from '../support/client.ts'

/** A handler that records each hook it calls, over an agent answering `ok`. */
function served() {
  const hooks: string[] = []
  const agent = defineAgent({
    name: 'assistant',
    model: fakeModel([
      [
        { type: 'text-delta', delta: 'ok' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ]),
    budget: { maxSteps: 1 },
  })
  const handler = aguiHandler({
    agent,
    start: () => {
      hooks.push('start')
      return { input: 'Hi' }
    },
    resume: async () => {
      hooks.push('resume')
      return new Response(null, { status: 204 })
    },
  })
  return { handler, hooks }
}

/** A posted run; without `type`, the body is bytes, so that the runtime adds no header. */
const posted = (body: object, type?: string) =>
  new Request('http://localhost/runs', {
    method: 'POST',
    ...(type === undefined ? {} : { headers: { 'content-type': type } }),
    body: new TextEncoder().encode(JSON.stringify(body)),
  })

const NEW_RUN = runBody('thread-1', 'run-1')
const RESUME = { ...NEW_RUN, resume: [{ interruptId: 'request-1', status: 'resolved' }] }

describe('the content type of a run', () => {
  it('given a new run or a resume posted with no content type, a type a browser sends without a preflight, a longer or suffixed type or a list of types, when the handler receives it, then 415 with a fixed text, the body unread and no hook called', async () => {
    const types = [
      undefined,
      '',
      'text/plain',
      'text/plain;charset=UTF-8',
      'text/plain; application/json',
      'application/x-www-form-urlencoded',
      'multipart/form-data; boundary=x',
      'application/jsonp',
      'application/ld+json',
      'text/plain, application/json',
      'application/json, text/plain',
    ]
    for (const type of types) {
      for (const body of [NEW_RUN, RESUME]) {
        const { handler, hooks } = served()
        const request = posted(body, type)

        const response = await handler(request)

        expect([type, response.status]).toEqual([type, 415])
        expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8')
        expect(await response.text()).toBe('The content type must be application/json.')
        expect(request.bodyUsed).toBe(false)
        expect(hooks).toEqual([])
      }
    }
  })

  it('given application/json in any case, with or without parameters, when the handler receives it, then the run starts', async () => {
    for (const type of [
      'application/json',
      'application/json; charset=utf-8',
      'Application/JSON ;charset=utf-8',
    ]) {
      const { handler, hooks } = served()

      const response = await handler(posted(NEW_RUN, type))

      expect([type, response.status]).toEqual([type, 200])
      expect(await response.text()).toContain('RUN_FINISHED')
      expect(hooks).toEqual(['start'])
    }
  })
})
