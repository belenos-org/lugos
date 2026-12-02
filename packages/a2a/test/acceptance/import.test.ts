// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Importing the package, and the caller's effect and approval (ADR 0011, sections 6 and 7):
// FR-A2A11, in a module scope of its own. This file imports nothing that loads the A2A SDK before
// the package, so the globals it reads before the import are those of a scope where the SDK was
// never loaded; the test support, which loads the SDK's server, is imported after.
import { denyNetwork } from '@lugos/testing/deny-network'
import { describe, expect, it, vi } from 'vitest'

describe('importing @lugos/a2a', () => {
  it('FR-A2A11: given a fresh module scope, the suite-wide denyNetwork, a connection with effect: read, and one with needsApproval: true, when @lugos/a2a is imported, connectA2a is called and runs call each tool, then the import adds no globalThis key, starts no timer and calls no fetch; denyNetwork records 0 attempts across connection and runs (the only fetch called is the caller’s); effect: read gives a read tool and needsApproval: true makes the first tool call interrupt for approval before any SendMessage', async () => {
    const keys = Reflect.ownKeys(globalThis)
    const timers = [vi.spyOn(globalThis, 'setTimeout'), vi.spyOn(globalThis, 'setInterval')]
    const globalFetch = vi.spyOn(globalThis, 'fetch')
    let imported: typeof import('../../src/index.ts')
    try {
      imported = await import('../../src/index.ts')
      expect(Reflect.ownKeys(globalThis)).toEqual(keys)
      for (const timer of timers) expect(timer).not.toHaveBeenCalled()
      expect(globalFetch).not.toHaveBeenCalled()
    } finally {
      for (const spy of [...timers, globalFetch]) spy.mockRestore()
    }

    const denial = denyNetwork()
    try {
      const { connectA2a } = imported
      const { tckExecutor } = await import('../support/executor.ts')
      const { testFetch } = await import('../support/fetch.ts')
      const { callTurn, scriptedAgent, textTurn } = await import('../support/runs.ts')
      const { AGENT_URL, a2aServer, agentCard } = await import('../support/server.ts')
      const wire = testFetch(a2aServer({ card: agentCard(), executor: tckExecutor().executor }))
      const run = (tool: Parameters<typeof scriptedAgent>[0][number]) =>
        scriptedAgent(
          [tool],
          [callTurn('weather', 'tck-complete-task weather'), textTurn('Done.')],
        ).agent.run('Ask the remote agent.').result

      const reading = await connectA2a({
        url: AGENT_URL,
        fetch: wire.fetch,
        name: 'weather',
        effect: 'read',
      })
      expect(reading.tool.effect).toBe('read')
      expect((await run(reading.tool)).stopReason).toBe('end')
      const sent = wire.requests.length

      const gated = await connectA2a({
        url: AGENT_URL,
        fetch: wire.fetch,
        name: 'weather',
        needsApproval: true,
      })
      expect(gated.tool.effect).toBe('external')
      const asked = await run(gated.tool)
      expect(asked.stopReason).toBe('interrupted')
      expect(
        asked.state?.approvals.map(({ call, elicitation }) => [call?.name, elicitation]),
      ).toEqual([['weather', undefined]])
      // The gated connection read its card, and nothing else was sent.
      expect(wire.requests.slice(sent).map(({ method }) => method)).toEqual(['GET'])
      expect(denial.attempts).toEqual([])
    } finally {
      denial.restore()
    }
  })
})
