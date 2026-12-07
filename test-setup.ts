// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Suite-wide network denial (FR-K2, ADR 0002 section 9), loaded by bunfig.toml [test] preload and
// Vitest setupFiles. Every test must end with no new refused attempt, so each file ends with 0.
import { afterEach, expect } from 'vitest'
import { denyNetwork } from './typescript/packages/testing/src/deny-network.ts'

const suite = denyNetwork()
let checked = 0

afterEach(() => {
  const fresh = suite.attempts.slice(checked)
  checked = suite.attempts.length
  expect(fresh, 'network attempts refused by the suite-wide denyNetwork').toEqual([])
})
