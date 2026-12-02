// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Internal test: the Node coverage of src/runtime/carriers.ts, which the usage tests reach only
// through dist/. Their behaviour is documented by the usage tests
// let-the-model-repair-an-invalid-interface and send-only-valid-surfaces-to-the-client.
import type { AgentEvent, JsonValue, ToolResult } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { a2uiActivity, a2uiPayload, readCatalog } from '../../src/index.ts'
import { catalogDocument, plantedPayloads, surface, validComponents } from '../support/catalog.ts'

const catalog = readCatalog(catalogDocument())

describe('a2uiPayload and a2uiActivity', () => {
  it('accept a valid payload, give one issue per error with its path, and carry only valid surfaces', async () => {
    const validator = a2uiPayload(catalog)['~standard']
    const valid = { a2ui_operations: surface(validComponents()) }
    expect(await validator.validate(valid)).toEqual({ value: valid })
    const invalid = plantedPayloads()[0]?.payload ?? []
    const checked = await validator.validate({ a2ui_operations: invalid })
    expect(checked.issues?.[0]?.message).toMatch(/^\/a2ui_operations\//)
    expect((await validator.validate(undefined)).issues?.[0]?.message).toMatch(/^\/: /)

    const activities = a2uiActivity(catalog)
    const result = (kind: ToolResult['kind'], operations: JsonValue[]): AgentEvent => ({
      type: 'tool.result',
      result: { callId: 'call-7', name: 'show', kind, output: { a2ui_operations: operations } },
    })
    expect(activities(result('value', valid.a2ui_operations))).toEqual({
      messageId: 'a2ui-surface-call-7',
      activityType: 'a2ui-surface',
      content: valid,
      replace: true,
    })
    expect(activities(result('value', invalid))).toBeUndefined()
    expect(activities(result('error', valid.a2ui_operations))).toBeUndefined()
    expect(activities({ type: 'text.delta', messageId: 'm1', delta: 'Hello' })).toBeUndefined()
  })
})
