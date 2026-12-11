// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The audited agent keeps the RunHandle protocol of every agent (ADR 0028): the shared contract
// of @lugos/testing, run against auditedAgent with a sink that accepts every entry.
import { fixedClock } from '@lugos/testing'
import { runHandleContract } from '@lugos/testing/contracts'
import { describe, it } from 'vitest'
import { auditedAgent } from '../../src/index.ts'

describe('the audited agent keeps the run-handle contract', () => {
  const contract = runHandleContract((agent) =>
    auditedAgent(agent, { sink: () => {}, clock: fixedClock(0) }),
  )
  for (const { name, run } of contract) it(name, run)
})
