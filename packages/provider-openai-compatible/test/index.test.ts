// SPDX-License-Identifier: CECILL-C
// Skeleton test: the package builds and its entry point loads under both runners.
import { describe, expect, it } from 'vitest'
import { packageName } from '../src/index.ts'

describe('@lugos/provider-openai-compatible skeleton', () => {
  it('exposes its package name', () => {
    expect(packageName).toBe('@lugos/provider-openai-compatible')
  })
})
