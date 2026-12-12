// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-C4 across every package: importing each entry point, building a provider, defining agents,
// and (M3 and M4 NFR-5) reading a catalogue, building the ask tool, a memory conversation store,
// an AG-UI handler and an Elysia plugin with conversations, and (M5 NFR-5) a desk with runs, a
// handler and a plugin whose new runs are durable add no globalThis key, start no timer and call
// no fetch. The test-only oracles are not imported here.
// The suite-wide denyNetwork (test-setup.ts) has already replaced fetch before this file runs;
// the spies pass through it.
import { describe, expect, it, vi } from 'vitest'

describe('no side effect on import', () => {
  it('FR-C4: given limits that are not a positive integer number of steps or non-negative integer token counts, when defineAgent is called after importing every package entry point, and readCatalog, aguiHandler and lugos are called, then it throws LugosConfigError, and the imports and calls add no globalThis key, start no timer and call no fetch', async () => {
    const keys = Reflect.ownKeys(globalThis)
    const spies = [
      vi.spyOn(globalThis, 'setTimeout'),
      vi.spyOn(globalThis, 'setInterval'),
      vi.spyOn(globalThis, 'fetch'),
    ]

    const [core, testing, denial, contracts, provider, , , hitl, , agui, a2ui, elysia] =
      await Promise.all([
        import('@lugos/core'),
        import('@lugos/testing'),
        import('@lugos/testing/deny-network'),
        import('@lugos/testing/contracts'),
        import('@lugos/provider-http'),
        import('@lugos/tools'),
        import('@lugos/rag'),
        import('@lugos/hitl'),
        import('@lugos/evals'),
        import('@lugos/ag-ui'),
        import('@lugos/a2ui'),
        import('@lugos/elysia'),
        import('@lugos/mcp'),
        import('@lugos/otel'),
        import('@lugos/a2a'),
        import('@lugos/models'),
        import('@lugos/context'),
        import('@lugos/governance'),
        import('@lugos/stores'),
      ])
    const remote = provider.httpProvider({
      name: 'example',
      baseURL: 'https://inference.example.invalid/v1',
      apiKey: () => 'unused',
    })
    const models = [remote.chat('chat-model'), testing.fakeModel([], { id: 'fake:model' })]
    for (const model of models) {
      for (const budget of [{ maxSteps: 0 }, { maxSteps: 1, maxOutputTokens: -1 }]) {
        expect(() => core.defineAgent({ name: 'a', model, budget })).toThrow(core.LugosConfigError)
      }
      const budget = { maxSteps: 1, maxOutputTokens: 100 }
      const agent = core.defineAgent({ name: 'a', model, budget, tools: [] })
      expect(agent.name).toBe('a')
    }
    remote.embedding('embedding-model')
    remote.transcription('transcription-model')

    const catalog = a2ui.readCatalog({
      catalogId: 'example.com:cards',
      components: {
        Card: {
          allowedParents: ['Surface'],
          properties: { component: { const: 'Card' } },
          required: ['component'],
        },
      },
    })
    const agent = core.defineAgent({
      name: 'served',
      model: testing.fakeModel([], { id: 'fake:served' }),
      budget: { maxSteps: 1 },
    })
    const start = () => ({ input: 'Hi' })
    const activities = a2ui.a2uiActivity(catalog)
    const ask = hitl.askTool()
    expect(ask.name).toBe('ask')
    const conversations = testing.memoryConversationStore()
    expect(typeof agui.aguiHandler({ agent, start, activities, conversations })).toBe('function')
    const desk = hitl.createApprovals({
      store: hitl.memoryApprovalStore(),
      clock: testing.fixedClock(0),
    })
    const plugin = elysia.lugos({
      agents: { served: agent },
      start,
      activities,
      conversations,
      approvals: {
        desk,
        actor: () => 'editor',
        canAnswer: () => true,
        assign: (_interrupts, { actor }) => ({ assignees: [actor], ttlMs: 1_000 }),
      },
    })
    expect(plugin).toBeDefined()
    // The same with durable runs (M5 NFR-5): a desk with runs, a handler and a plugin whose new
    // runs are durable.
    const durableDesk = hitl.createApprovals({
      store: hitl.memoryApprovalStore(),
      clock: testing.fixedClock(0),
      runs: { store: hitl.memoryRunStore(), ids: testing.sequentialIds('lease-'), leaseMs: 1_000 },
    })
    const durableStart = ({ resuming }: { readonly resuming: boolean }) => ({
      input: 'Hi',
      ...(!resuming && { durable: durableDesk.durableRun() }),
    })
    expect(typeof agui.aguiHandler({ agent, start: durableStart, conversations })).toBe('function')
    const durablePlugin = elysia.lugos({
      agents: { served: agent },
      start: durableStart,
      conversations,
      approvals: {
        desk: durableDesk,
        actor: () => 'editor',
        canAnswer: () => true,
        assign: (_interrupts, { actor }) => ({ assignees: [actor], ttlMs: 1_000 }),
      },
    })
    expect(durablePlugin).toBeDefined()

    expect(typeof denial.denyNetwork).toBe('function')
    expect(contracts.modelPortScenarios.length).toBeGreaterThan(0)
    expect(Reflect.ownKeys(globalThis)).toEqual(keys)
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled()
      spy.mockRestore()
    }
  })
})
