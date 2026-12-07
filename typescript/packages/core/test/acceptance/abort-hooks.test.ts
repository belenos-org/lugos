// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import type { AgentEvent, Middleware, RunHandle, Tool } from '../../src/index.ts'
import { defineAgent } from '../../src/index.ts'
import {
  deferred,
  fixedClock,
  scriptedModel,
  sequentialIds,
  textTurn,
  toolTurn,
} from '../support/scripted-model.ts'

const lookup: Tool = {
  name: 'lookup',
  description: 'Looks something up.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () => 'found',
}

/** Resolves with the run's events, or with `'hung'` when it has not ended 500 ms after the abort. */
async function eventsAfterAbort(
  run: RunHandle,
  entered: Promise<void>,
  controller: AbortController,
) {
  const seen: AgentEvent[] = []
  const done = (async () => {
    for await (const event of run) seen.push(event)
    return seen
  })()
  await entered
  controller.abort()
  let timer: ReturnType<typeof setTimeout> | undefined
  const hung = new Promise<'hung'>((resolve) => {
    timer = setTimeout(() => resolve('hung'), 500)
  })
  const outcome = await Promise.race([done, hung])
  clearTimeout(timer)
  return outcome
}

/** A hook that never settles; `entered` resolves once it is called. */
function hangingHook() {
  const entered = deferred()
  const hook = () => {
    entered.resolve()
    return new Promise<never>(() => {})
  }
  return { hook, entered: entered.promise }
}

describe('abort during hooks and output validation (regression lugos-yfo)', () => {
  const hooks = ['beforeModel', 'afterModel', 'beforeTool', 'afterTool'] as const
  for (const name of hooks) {
    it(`given a ${name} hook that never settles, when the signal fires, then the run ends with aborted at once`, async () => {
      const { hook, entered } = hangingHook()
      const middleware: Middleware = {
        beforeModel: { beforeModel: hook },
        afterModel: { afterModel: hook },
        beforeTool: { beforeTool: hook },
        afterTool: { afterTool: hook },
      }[name]
      const controller = new AbortController()
      const agent = defineAgent({
        name: 'hooked',
        model: scriptedModel([toolTurn([['c1', 'lookup', '{}']]), textTurn(['done'])]),
        tools: [lookup],
        middleware: [middleware],
        budget: { maxSteps: 3 },
        clock: fixedClock(),
        ids: sequentialIds(),
      })

      const events = await eventsAfterAbort(
        agent.run('go', { signal: controller.signal }),
        entered,
        controller,
      )

      expect(events).not.toBe('hung')
      expect(events).toContainEqual({ type: 'run.finished', stopReason: 'aborted' })
    })
  }

  it('given an output validator that never settles, when the signal fires, then the run ends with aborted at once', async () => {
    const { hook, entered } = hangingHook()
    const controller = new AbortController()
    const agent = defineAgent({
      name: 'structured',
      model: scriptedModel([textTurn(['{"ok":true}'])]),
      output: {
        schema: { type: 'object' },
        validate: { '~standard': { version: 1, vendor: 'test', validate: hook } },
      },
      budget: { maxSteps: 1 },
      clock: fixedClock(),
      ids: sequentialIds(),
    })

    const events = await eventsAfterAbort(
      agent.run('go', { signal: controller.signal }),
      entered,
      controller,
    )

    expect(events).not.toBe('hung')
    expect(events).toContainEqual({ type: 'run.finished', stopReason: 'aborted' })
  })
})
