// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-ACF2: the ACTS client parse tests (draft), ported offline (ADR 0011, section 11). Each golden
// payload of the fixture is served, changed only by the adaptations its entry lists, by a
// hand-written wire fixture after a fixed card, and a run calls the remote agent's tool once:
// lugos checks its own mapping (a value, an ask or a `tool_failed` error), not only parsing.
import type { JsonValue, RunResult, ToolResultPart } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { connectA2a } from '../../src/index.ts'
import { SEND_MESSAGE, testFetch } from '../support/fetch.ts'
import { callTurn, scriptedAgent, textTurn, toolResultsIn } from '../support/runs.ts'
import { AGENT_URL, agentCard, CARD_URL, RPC_URL } from '../support/server.ts'
import { wireFixture } from '../support/wire.ts'
import { applicable, served } from './fixture.ts'

type Parsed = {
  readonly result: RunResult
  /** The tool results of the model's second request, when the run made one. */
  readonly results: readonly ToolResultPart[]
  /** The requests the test `fetch` recorded, as `<method> <url> <JSON-RPC method>`. */
  readonly sent: readonly string[]
  readonly refused: readonly string[]
}

/** Serves the golden payload of `id` after a fixed card, and runs one call of the tool. */
async function parse(id: string): Promise<Parsed> {
  const wire = testFetch(wireFixture(AGENT_URL, agentCard(), [served(applicable(id))]))
  const connection = await connectA2a({ url: AGENT_URL, fetch: wire.fetch, name: 'weather' })
  const { agent, model } = scriptedAgent(
    [connection.tool],
    [callTurn('weather', 'What is the weather?'), textTurn('Done.')],
  )
  const result = await agent.run('Ask the remote agent.').result
  return {
    result,
    results: toolResultsIn(model.requests[1]),
    sent: wire.requests.map((recorded) =>
      [recorded.method, recorded.url.href, recorded.rpcMethod ?? ''].join(' ').trim(),
    ),
    refused: wire.refused,
  }
}

/** The one tool result the model received, as a value. */
const value = (output: JsonValue): readonly ToolResultPart[] => [
  { type: 'tool-result', callId: 'call-1', name: 'weather', kind: 'value', output },
]

describe('the ACTS client parse tests', () => {
  it('FR-ACF2: given the golden payloads of CLIENT-PARSE-001 to -006, each served byte for byte except the adaptations the fixture of FR-ACF1 lists for it, by a hand-written wire fixture after a fixed card, when a run calls the tool once per payload, then 001 (a completed task) and 003 give values holding the artifacts’ text and the task’s ids; 002 (a direct message) a value without taskId; 004 (a JSON-RPC error envelope) a tool_failed error naming the error; 005 (INPUT_REQUIRED with a status message) an interrupt whose message is the status text; 006 (text, data, raw and url parts) a value whose text, data and files hold the parts in order, the url part by reference and the raw part as { filename?, mediaType?, bytes } with its byte count and no content', async () => {
    const one = await parse('CLIENT-PARSE-001')
    const two = await parse('CLIENT-PARSE-002')
    const three = await parse('CLIENT-PARSE-003')
    const four = await parse('CLIENT-PARSE-004')
    const five = await parse('CLIENT-PARSE-005')
    const six = await parse('CLIENT-PARSE-006')

    for (const parsed of [one, two, three, four, five, six]) {
      expect(parsed.sent).toEqual([`GET ${CARD_URL}`, `POST ${RPC_URL} ${SEND_MESSAGE}`])
      expect(parsed.refused).toEqual([])
    }

    expect(one.result.stopReason).toBe('end')
    expect(one.results).toEqual(
      value({ text: 'hello world', taskId: 'task-abc-123', contextId: 'ctx-001' }),
    )
    expect(three.result.stopReason).toBe('end')
    expect(three.results).toEqual(
      value({
        text: 'result text',
        data: [{ key: 'value' }],
        taskId: 'task-xyz-789',
        contextId: 'ctx-002',
      }),
    )

    expect(two.result.stopReason).toBe('end')
    expect(two.results).toEqual(value({ text: 'I can help with that' }))

    expect(four.result.stopReason).toBe('end')
    expect(four.results).toHaveLength(1)
    expect(four.results[0]).toMatchObject({
      callId: 'call-1',
      kind: 'error',
      output: { code: 'tool_failed', message: expect.stringContaining('TaskNotFoundError') },
    })

    expect(five.result.stopReason).toBe('interrupted')
    expect(five.results).toEqual([])
    expect(five.result.state?.approvals).toHaveLength(1)
    expect(five.result.state?.approvals[0]?.elicitation?.message).toBe(
      'Please provide more details',
    )

    expect(six.result.stopReason).toBe('end')
    expect(six.results).toEqual(
      value({
        text: 'Plain text result',
        data: [{ temperature: 72.5, unit: 'fahrenheit' }],
        files: [
          { filename: 'report.pdf', mediaType: 'application/pdf', bytes: 8 },
          {
            url: 'https://example.com/report.pdf',
            filename: 'report.pdf',
            mediaType: 'application/pdf',
          },
        ],
        taskId: 'task-mixed-001',
        contextId: 'ctx-mixed-001',
      }),
    )
    expect(JSON.stringify(six.results)).not.toContain('JVBERi0xLjQ=')
  })
})
