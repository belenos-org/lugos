// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: show a rich view in the page for some events, such as a card for a tool's result. The
// `activities` option turns an event into an `ACTIVITY_SNAPSHOT`, written right after that
// event's own AG-UI events and before a terminal one. The README describes it
// (packages/ag-ui/README.md, "The handler's options"); record-approval-requests.test.ts shows
// activities for interrupts.
import { type AguiActivity, aguiHandler } from '@lugos/ag-ui'
import { type AgentEvent, defineAgent, type Tool } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

const forecast: Tool = {
  name: 'forecast',
  description: 'Gives the weather forecast.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () => ({ city: 'Lyon', sky: 'sunny', high: 24 }),
}
const clock: Tool = {
  name: 'clock',
  description: 'Gives the time.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () => ({ time: '20:00' }),
}

/** A weather card for each forecast result, a summary when the run ends, nothing otherwise. */
const cards = (event: AgentEvent): AguiActivity | undefined => {
  if (event.type === 'tool.result' && event.result.name === 'forecast') {
    return {
      messageId: `card-${event.result.callId}`,
      activityType: 'weather-card',
      content: { forecast: event.result.output },
      replace: true,
    }
  }
  if (event.type === 'run.finished') {
    return {
      messageId: 'summary',
      activityType: 'run-summary',
      content: { stopReason: event.stopReason },
    }
  }
  return undefined
}

describe('showing tool results as activities', () => {
  it('given an activities function that renders forecast results, when a run calls forecast and clock, then exactly one weather card follows the forecast result, and the summary comes right before RUN_FINISHED', async () => {
    const handle = aguiHandler({
      agent: defineAgent({
        name: 'weather',
        model: fakeModel([
          [
            { type: 'tool-call', callId: 'call-1', name: 'forecast', input: '{"city":"Lyon"}' },
            { type: 'tool-call', callId: 'call-2', name: 'clock', input: '{}' },
            { type: 'finish', finishReason: { unified: 'tool-calls' } },
          ],
          [
            { type: 'text-delta', delta: 'Sunny, 24 degrees.' },
            { type: 'finish', finishReason: { unified: 'stop' } },
          ],
        ]),
        tools: [forecast, clock],
        budget: { maxSteps: 4 },
      }),
      start: () => ({ input: 'Weather in Lyon tonight?' }),
      activities: cards,
    })

    const text = await (
      await handle(
        new Request('http://localhost/agents/weather/runs', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ threadId: 'thread-1', runId: 'run-1', messages: [] }),
        }),
      )
    ).text()
    const frames: { type: string; [key: string]: unknown }[] = text
      .split('\n\n')
      .filter((frame) => frame.startsWith('data: '))
      .map((frame) => JSON.parse(frame.slice('data: '.length)))

    const types = frames.map((frame) => frame.type)
    const resultAt = frames.findIndex(
      (frame) => frame.type === 'TOOL_CALL_RESULT' && frame.toolCallId === 'call-1',
    )
    expect(frames[resultAt + 1]).toEqual({
      type: 'ACTIVITY_SNAPSHOT',
      messageId: 'card-call-1',
      activityType: 'weather-card',
      content: { forecast: { city: 'Lyon', sky: 'sunny', high: 24 } },
      replace: true,
    })
    expect(types.filter((type) => type === 'ACTIVITY_SNAPSHOT')).toHaveLength(2)
    // A terminal event stays last: the run's own activity comes just before it.
    expect(frames.slice(-2)).toMatchObject([
      { type: 'ACTIVITY_SNAPSHOT', messageId: 'summary', content: { stopReason: 'end' } },
      { type: 'RUN_FINISHED', result: 'Sunny, 24 degrees.' },
    ])
  })
})
