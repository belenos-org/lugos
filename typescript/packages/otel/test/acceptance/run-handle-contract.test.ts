// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The traced agent keeps the RunHandle protocol of every agent (ADR 0028): the shared contract of
// @lugos/testing, run against tracedAgent with a tracer and a meter.

import { fixedClock } from '@lugos/testing'
import { runHandleContract } from '@lugos/testing/contracts'
import { metrics, trace } from '@opentelemetry/api'
import { describe, it } from 'vitest'
import { tracedAgent } from '../../src/index.ts'

describe('the traced agent keeps the run-handle contract', () => {
  const contract = runHandleContract((agent) =>
    tracedAgent(agent, {
      tracer: trace.getTracer('contract'),
      meter: metrics.getMeter('contract'),
      clock: fixedClock(0, 1),
    }),
  )
  for (const { name, run } of contract) it(name, run)
})
