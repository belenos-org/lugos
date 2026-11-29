// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import { packageName } from '../src/index.ts'

// FR-1, FR-2: the tracer test. It proves that the same file runs under
// `bun test` and under Vitest on Node 22, until real core behaviour arrives in M1.
describe('@lugos/core entry point', () => {
  it('exposes its package name', () => {
    expect(packageName).toBe('@lugos/core')
  })
})
