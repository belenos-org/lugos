// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-E1: the agent-with-tool example runs as a test under Bun and under Vitest on Node.
import { describe, expect, it } from 'vitest'
import { askGuide } from './agent.ts'

describe('agent-with-tool example', () => {
  it('FR-E1: given examples/agent-with-tool with a scripted model, when it runs as a test, then it ends with end and the tool answer', async () => {
    const { events, result } = await askGuide('What can I see in Paris on Saturday afternoon?')

    const toolResults = events.flatMap((event) =>
      event.type === 'tool.result' ? [event.result] : [],
    )
    expect(toolResults).toEqual([
      {
        callId: 'call-1',
        name: 'find_events',
        kind: 'value',
        output: [
          'Concert at the Philharmonie, 15:00',
          'Puppet show in the Jardin du Luxembourg, 16:00',
        ],
      },
    ])
    expect(result.stopReason).toBe('end')
    expect(result.output).toBe(
      'On Saturday in Paris: a concert at the Philharmonie at 15:00 and a puppet show in the Jardin du Luxembourg at 16:00.',
    )
  })
})
