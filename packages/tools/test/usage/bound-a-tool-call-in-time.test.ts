// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: bound a tool call in time, so a slow service never blocks the run. In tests, inject
// `timeoutSignal` to decide when the time limit fires instead of waiting for a real timer.
// The guide shows a timeout that has already fired:
// https://github.com/belenos-org/lugos/blob/main/docs/guides/tools.md#failure-cases
import type { Tool, ToolResult } from '@lugos/core'
import { defineAgent } from '@lugos/core'
import { fakeModel, sequentialIds } from '@lugos/testing'
import { defineTool } from '@lugos/tools'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

type Member = { readonly memberId: string }

/** Runs `tool` once through an agent; returns the tool results and the run result. */
async function callOnce(tool: Tool<unknown, Member>, signal?: AbortSignal) {
  const model = fakeModel([
    [
      { type: 'tool-call', callId: 'call-1', name: tool.name, input: '{}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'text-delta', delta: 'Done.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ])
  const agent = defineAgent<Member>({
    name: 'desk',
    model,
    tools: [tool],
    budget: { maxSteps: 3 },
    ids: sequentialIds('run-'),
  })
  const run = agent.run('Go.', { context: { memberId: 'm-17' }, ...(signal ? { signal } : {}) })
  const results: ToolResult[] = []
  for await (const event of run) if (event.type === 'tool.result') results.push(event.result)
  return { results, result: await run.result }
}

describe('bound a tool call in time', () => {
  it('given tools with timeoutMs that answer in time or throw, when the model calls them, then it receives the value, computed with the whole tool context, and a tool_failed error result, not tool_timeout', async () => {
    const asked: number[] = []
    const neverFires = (ms: number) => {
      asked.push(ms)
      return new AbortController().signal
    }
    const whoami = defineTool<Record<string, never>, Member>({
      name: 'whoami',
      description: 'The member and the key of this tool call.',
      input: z.object({}),
      effect: 'read',
      timeoutMs: 2_000,
      timeoutSignal: neverFires,
      execute: (_input, ctx) => `${ctx.context.memberId} ${ctx.idempotencyKey}`,
    })
    const broken = defineTool<Record<string, never>, Member>({
      name: 'broken',
      description: 'Fails at once.',
      input: z.object({}),
      effect: 'read',
      timeoutMs: 2_000,
      timeoutSignal: neverFires,
      execute: () => {
        throw new Error('the catalogue is down')
      },
    })

    const answered = await callOnce(whoami)
    const failed = await callOnce(broken)

    expect(asked).toEqual([2_000, 2_000])
    expect(answered.results).toMatchObject([
      { kind: 'value', output: expect.stringMatching(/^m-17 \S+:1:0$/) },
    ])
    expect(failed.results).toMatchObject([{ kind: 'error', output: { code: 'tool_failed' } }])
  })

  it('FR-TL3: given a tool whose work outlasts timeoutMs and ignores its signal, when the injected timeout fires, then the tool signal is aborted, the model receives tool_timeout at once and the run continues; a run abort still ends the run with aborted', async () => {
    const timer = new AbortController()
    let toolSignal: AbortSignal | undefined
    const slow = defineTool<Record<string, never>, Member>({
      name: 'slow_lookup',
      description: 'A lookup that never answers.',
      input: z.object({}),
      effect: 'read',
      timeoutMs: 50,
      timeoutSignal: () => timer.signal,
      execute: (_input, { signal }) => {
        toolSignal = signal
        timer.abort() // the time limit fires while the tool call is running
        return new Promise(() => {}) // and the work never settles
      },
    })

    const timedOut = await callOnce(slow)

    expect(toolSignal?.aborted).toBe(true)
    expect(timedOut.results).toMatchObject([{ kind: 'error', output: { code: 'tool_timeout' } }])
    expect(timedOut.result.stopReason).toBe('end')

    const caller = new AbortController()
    const held = defineTool<Record<string, never>, Member>({
      name: 'held',
      description: 'Waits until the run is aborted.',
      input: z.object({}),
      effect: 'read',
      timeoutMs: 50,
      timeoutSignal: () => new AbortController().signal, // never fires
      execute: (_input, { signal }) => {
        toolSignal = signal
        caller.abort() // the application aborts the whole run
        return new Promise(() => {})
      },
    })

    const aborted = await callOnce(held, caller.signal)

    expect(toolSignal?.aborted).toBe(true)
    expect(aborted.result.stopReason).toBe('aborted')
  })

  it('given a timeout signal that has already fired, when the tool call starts, then the model receives tool_timeout without waiting for execute', async () => {
    const late = defineTool<Record<string, never>, Member>({
      name: 'late',
      description: 'Answers after its time limit.',
      input: z.object({}),
      effect: 'read',
      timeoutMs: 1_000,
      timeoutSignal: () => AbortSignal.abort(),
      execute: () => new Promise((resolve) => setTimeout(() => resolve('too late'), 20)),
    })

    const { results } = await callOnce(late)

    expect(results).toMatchObject([{ kind: 'error', output: { code: 'tool_timeout' } }])
  })
})
