// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The smallest records that the tests of the stores keep.

export const stateOf = (runId: string, text = 'hello') =>
  ({
    version: 1,
    runId,
    agent: 'desk',
    messages: [{ role: 'user', content: [{ type: 'text', text }] }],
    step: 0,
    usage: { inputTokens: 0, outputTokens: 0 },
    pendingToolCalls: [],
    toolResults: [],
    approvals: [],
  }) as const

/** A run nobody holds. */
export const runOf = (runId: string, text?: string) =>
  ({
    runId,
    state: stateOf(runId, text),
    status: 'running',
    version: 0,
    journal: [],
  }) as const

export const requestOf = (requestId: string, createdAt = 1) =>
  ({
    requestId,
    runId: 'run-1',
    assignees: ['ana'],
    createdAt,
    expiresAt: 100,
    status: 'pending',
    version: 0,
  }) as const
