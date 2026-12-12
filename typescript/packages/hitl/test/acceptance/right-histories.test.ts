// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import { rightHistory } from '../support/right-histories.ts'

describe('authorize, in random histories', () => {
  it('given random sequences of crashes, rights, hooks, edits, forms, denials and lapsed authorizations, when each run is brought to its end, then no call runs twice without a stable key or an approved retry, the model never reads denied about a call that had started, no approved start goes unchecked or under a past authorization, an outage cancels nothing, and the edited input is the one that runs', async () => {
    const problems: string[] = []
    for (let seed = 1; seed <= 1_500; seed++) problems.push(...(await rightHistory(seed)))
    expect(problems).toEqual([])
  }, 30_000)
})
