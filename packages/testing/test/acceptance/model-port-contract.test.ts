// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-A4: the ModelPort contract passes against fakeModel and fails the ordering case against a
// planted port that emits a part after finish.
import { describe, expect, it } from 'vitest'
import { modelPortContract, modelPortScenarios } from '../../src/contracts.ts'
import { fakeModel } from '../../src/index.ts'

const outcomes = async (cases: ReturnType<typeof modelPortContract>) =>
  Promise.all(
    cases.map(async ({ name, run }) => ({
      name,
      passed: await run().then(
        () => true,
        () => false,
      ),
    })),
  )

describe('modelPortContract', () => {
  it('FR-A4: given modelPortContract and its fixed scenarios, when it runs against fakeModel and against a planted port that emits a part after finish, then fakeModel passes every case and the planted port fails the ordering case', async () => {
    expect(modelPortScenarios.map((scenario) => scenario.name)).toEqual([
      'text reply',
      'tool-call reply',
    ])

    const honest = await outcomes(modelPortContract((scenario) => fakeModel([scenario.reply])))
    expect(honest.length).toBeGreaterThanOrEqual(4)
    expect(honest.filter((outcome) => !outcome.passed)).toEqual([])

    const planted = await outcomes(
      modelPortContract((scenario) =>
        fakeModel([[...scenario.reply, { type: 'text-delta', delta: 'late' }]], {
          id: 'planted:after-finish',
        }),
      ),
    )
    const failed = planted.filter((outcome) => !outcome.passed).map((outcome) => outcome.name)
    expect(failed.length).toBeGreaterThan(0)
    expect(
      failed.every((name) => name.includes('its last part is its only finish or error part')),
    ).toBe(true)
  })
})
