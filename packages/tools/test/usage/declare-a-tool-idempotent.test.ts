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
  it("FR-IK2: given defineTool with effect: 'external' and idempotent: true, and the same definition without idempotent, when the tools are built, then the first tool's idempotent is true and the second has no idempotent field", () => {
    expect(defineTool({ ...notify, idempotent: true }).idempotent).toBe(true)
    expect('idempotent' in defineTool(notify)).toBe(false)
  })
})
