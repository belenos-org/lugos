// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The package resolves through its published entry point and exports exactly its public API.
import { describe, expect, it } from 'vitest'

describe('@lugos/hitl entry point', () => {
  it('exports its functions: approvals, elicitation and durable runs', async () => {
    const entry = await import('@lugos/hitl')
    expect(Object.keys(entry).sort()).toEqual([
      'a2aTaskState',
      'askTool',
      'checkElicitation',
      'createApprovals',
      'mcpTaskStatus',
      'memoryApprovalStore',
      'memoryRunStore',
      'parseElicitation',
      'runStatus',
    ])
    expect(typeof entry.memoryApprovalStore.fromJSON).toBe('function')
  })
})
