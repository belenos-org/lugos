// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-OT3 (ADR 0010, section 5): without tracedAgent nothing is traced, even with a provider
// registered globally; importing the package and building a traced agent has no side effect.
// This file imports the package only inside the test, so that Vitest gives it a fresh module
// scope. Bun's runner shares the module cache and globalThis between files, so there the import
// may be cached and the no-side-effect half holds only under Vitest (test-node). The suite-wide
// denyNetwork has already replaced fetch; the spy passes through it.
import { fakeModel } from '@lugos/testing'
import { trace } from '@opentelemetry/api'
import { describe, expect, it, vi } from 'vitest'
import { agentOver, collect, memoryTracing, reply, tool } from '../support/tracing.ts'

describe('FR-OT3 nothing is traced without tracedAgent', () => {
  it('FR-OT3: given a provider registered globally with a span processor counting onStart and an exporter counting exports, unregistered in a finally, and a fresh module scope, when an agent runs without tracedAgent and @lugos/otel is imported and tracedAgent built but not run, then the processor counts 0 started spans and the exporter 0 exports, and the import and the call add no globalThis key, start no timer and call no fetch', async () => {
    const tracing = memoryTracing()
    const spies: { mockRestore(): void }[] = []
    try {
      expect(trace.setGlobalTracerProvider(tracing.provider)).toBe(true)
      const agent = agentOver(
        fakeModel([reply([], [{ callId: 'call-1', name: 'lookup' }]), reply(['Done.'])]),
        { tools: [tool('lookup')] },
      )
      const events = await collect(agent.run('Go'))
      expect(events.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })

      const keys = Reflect.ownKeys(globalThis)
      const timeouts = vi.spyOn(globalThis, 'setTimeout')
      const intervals = vi.spyOn(globalThis, 'setInterval')
      const fetches = vi.spyOn(globalThis, 'fetch')
      spies.push(timeouts, intervals, fetches)
      const otel = await import('../../src/index.ts')
      const traced = otel.tracedAgent(agent, { tracer: trace.getTracer('application') })
      expect(traced.name).toBe('reader')
      expect(Reflect.ownKeys(globalThis)).toEqual(keys)
      expect(timeouts).not.toHaveBeenCalled()
      expect(intervals).not.toHaveBeenCalled()
      expect(fetches).not.toHaveBeenCalled()

      expect(await tracing.spans()).toEqual([])
      expect(tracing.counts).toEqual({ started: 0, ended: 0, exports: 0 })
    } finally {
      for (const spy of spies) spy.mockRestore()
      trace.disable()
    }
  })
})
