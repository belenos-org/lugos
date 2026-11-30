// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Where a payload meets the runtime (ADR 0006, section 6): a tool's output validator, and the
// AG-UI activity that carries a valid surface to the client.
import type { AgentEvent, JsonValue, Tool } from '@lugos/core'
import type { Catalog } from '../domain/catalog.ts'
import { checkPayload } from '../domain/messages.ts'

/** A tool output that carries one A2UI surface. */
export type A2uiPayload = { readonly a2ui_operations: readonly JsonValue[] }

/** An activity snapshot carrying a valid surface, in the `@ag-ui/a2ui-middleware` convention. */
export type A2uiActivity = {
  readonly messageId: string
  readonly activityType: 'a2ui-surface'
  readonly content: A2uiPayload
  readonly replace: true
}

const isPayload = (catalog: Catalog, value: unknown): value is A2uiPayload =>
  checkPayload(catalog, value).length === 0

/**
 * A Standard Schema validator of `{ a2ui_operations: [...] }`, usable as a `defineTool` output.
 * Each error becomes an issue whose message starts with its path, so an invalid interface goes
 * back to the model as `output_invalid`, and the model can repair it.
 */
export function a2uiPayload(catalog: Catalog): NonNullable<Tool<A2uiPayload>['validate']> {
  const validate = (value: unknown) => {
    if (isPayload(catalog, value)) return { value }
    const issues = checkPayload(catalog, value).map((error) => ({
      message: `${error.path || '/'}: ${error.message}`,
    }))
    return { issues }
  }
  return { '~standard': { version: 1, vendor: 'lugos', validate } }
}

/**
 * The `activities` function of an AG-UI handler: a `tool.result` of kind `value` whose output
 * is a valid `{ a2ui_operations }` becomes a replacing `a2ui-surface` snapshot. Anything else
 * gives undefined.
 */
export function a2uiActivity(catalog: Catalog): (event: AgentEvent) => A2uiActivity | undefined {
  return (event) => {
    if (event.type !== 'tool.result' || event.result.kind !== 'value') return undefined
    const { callId, output } = event.result
    if (!isPayload(catalog, output)) return undefined
    const content = { a2ui_operations: output.a2ui_operations }
    return {
      messageId: `a2ui-surface-${callId}`,
      activityType: 'a2ui-surface',
      content,
      replace: true,
    }
  }
}
