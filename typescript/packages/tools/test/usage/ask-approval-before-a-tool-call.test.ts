// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: make a tool call wait for a human's approval. The guide pauses and resumes a run whose
// write tool has `needsApproval: true`:
// https://github.com/belenos-org/lugos/blob/main/docs/guides/tools.md#a-complete-program
// This file shows the predicate form, which asks only when the input calls for it, and stops at
// the pause: approving and resuming the run are shown in the guide (step 5, Resume).
import { defineAgent } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { defineTool } from '@lugos/tools'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

/** A scripted model that renews `copies` copies, then answers. */
const renewing = (copies: number) =>
  fakeModel([
    [
      {
        type: 'tool-call',
        callId: 'call-1',
        name: 'renew_loans',
        input: JSON.stringify({ copies }),
      },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'text-delta', delta: 'Renewed.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ])

describe('ask approval before a tool call', () => {
  it('given a write tool whose needsApproval is true or a predicate, when the model calls it, then the run pauses with an approval request only when the predicate says so', async () => {
    const renewed: number[] = []
    const renewLoans = (needsApproval: boolean | ((input: { copies: number }) => boolean)) =>
      defineTool({
        name: 'renew_loans',
        description: 'Renew the member’s loans.',
        input: z.object({ copies: z.number().int() }),
        effect: 'write',
        needsApproval,
        execute: ({ copies }) => {
          renewed.push(copies)
          return 'renewed'
        },
      })
    const aboveThree = ({ copies }: { copies: number }) => copies > 3

    const run = (needsApproval: Parameters<typeof renewLoans>[0], copies: number) =>
      defineAgent({
        name: 'desk',
        model: renewing(copies),
        tools: [renewLoans(needsApproval)],
        budget: { maxSteps: 3 },
      }).run('Renew my loans.').result

    const always = await run(true, 1)
    expect(always.stopReason).toBe('interrupted')
    expect(always.state?.approvals).toMatchObject([
      { call: { name: 'renew_loans' }, effect: 'write' },
    ])

    const few = await run(aboveThree, 2)
    expect([few.stopReason, few.output]).toEqual(['end', 'Renewed.'])

    const many = await run(aboveThree, 5)
    expect(many.stopReason).toBe('interrupted')
    expect(renewed).toEqual([2]) // only the tool call that needed no approval ran
  })
})
