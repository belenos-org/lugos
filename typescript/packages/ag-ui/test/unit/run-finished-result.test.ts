// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// RUN_FINISHED's `result` (ADR 0026 §8, `lugos-7hl`): AG-UI's schema forbids `null` there, so a
// run whose output is `null` finishes without `result`, as one whose output is absent does.
import { EventSchemas } from '@ag-ui/core/schemas'
import type { AgentEvent } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { aguiEvents } from '../../src/index.ts'

const IDS = { threadId: 't1', runId: 'r1' }

/** The RUN_FINISHED of a run that ends at once with `finished`. */
function finishedOf(finished: AgentEvent) {
  const events: AgentEvent[] = [{ type: 'run.started', runId: 'lugos-1', agent: 'a' }, finished]
  const mapped = aguiEvents(events, IDS)
  expect(mapped.map((event) => event.type)).toEqual(['RUN_STARTED', 'RUN_FINISHED'])
  return mapped[1]
}

describe('FR-PMD19', () => {
  it('FR-PMD19: given runs ending with output null, with no output and with output "Done.", when aguiEvents maps each, then every RUN_FINISHED passes the AG-UI schema, null and absent give no result, and the value gives result "Done."', () => {
    const cases = [
      { output: null, expected: undefined },
      { output: undefined, expected: undefined },
      { output: 'Done.', expected: 'Done.' },
    ]
    for (const { output, expected } of cases) {
      const finished = finishedOf({
        type: 'run.finished',
        stopReason: 'end',
        ...(output === undefined ? {} : { output }),
      })
      expect(EventSchemas.safeParse(finished).success, String(output)).toBe(true)
      expect(Object.hasOwn(finished ?? {}, 'result'), String(output)).toBe(expected !== undefined)
      expect(finished).toMatchObject({ type: 'RUN_FINISHED', threadId: 't1', runId: 'r1' })
      if (expected !== undefined) expect(finished).toMatchObject({ result: expected })
    }
  })
})
