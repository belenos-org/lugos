// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: declare that a tool may run again safely. The guide forwards ctx.idempotencyKey to the
// service that deduplicates reservations:
// https://github.com/belenos-org/lugos/blob/main/docs/guides/tools.md#the-steps (step 6)
// A ToolDefinition can be written once and shared, then given to defineTool.
import type { ToolDefinition } from '@lugos/tools'
import { defineTool } from '@lugos/tools'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

const notify: ToolDefinition<{ memberId: string }> = {
  name: 'notify_member',
  description: 'Tell a member their book is ready.',
  input: z.object({ memberId: z.string() }),
  effect: 'external',
  execute: ({ memberId }) => `notified ${memberId}`,
}

describe('declare a tool idempotent', () => {
  it("FR-IK2: given defineTool with effect: 'external' and idempotent: true, idempotent: false, and the same definition without idempotent, when the tools are built, then idempotent is true, false, and absent", () => {
    expect(defineTool({ ...notify, idempotent: true }).idempotent).toBe(true)
    // false is kept: a durable run never executes this tool again after an unknown outcome.
    expect(defineTool({ ...notify, idempotent: false }).idempotent).toBe(false)
    expect('idempotent' in defineTool(notify)).toBe(false)
  })
})
