// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-CF3: the `sep-2322-client-request-state` client scenario of the official conformance suite
// (ADR 0010, section 8), ported in process. Its mock's behaviour comes from the official server
// SDK behind the `fetch` passed to `connectMcp`, and records each check as the mock does; the
// answer without `resultType`, which that SDK never sends, is a hand-written wire fixture.
import { describe, expect, it } from 'vitest'
import { connectMcp } from '../../src/index.ts'
import {
  failedChecks,
  MCP_URL,
  type Recorded,
  scenarioServer,
  textResult,
  toolResultsIn,
} from './in-process-server.ts'
import { inputRequired, resumeApproved, roundsAgent } from './rounds.ts'
import { callTurn, textTurn } from './runs.ts'
import { MRTR_FORM, MRTR_TEXT, MRTR_TOOLS, scenario } from './scenarios.ts'

type Outcome = {
  readonly id: string
  readonly status: 'SUCCESS' | 'FAILURE'
  readonly errorMessage?: string
}

const CHECK = {
  echoed: 'sep-2322-client-request-state-echoed',
  idDifferent: 'sep-2322-client-jsonrpc-id-different',
  noState: 'sep-2322-client-no-state-omitted',
  isolation: 'sep-2322-client-parallel-isolation',
  resultType: 'sep-2322-default-result-type-complete',
} as const

const ask = (message: string) => ({
  method: 'elicitation/create' as const,
  params: { message, requestedSchema: MRTR_FORM },
})

/** The scenario's mock (dist/index.js 1145:27989): each tool and the checks it records. */
function requestStateServer() {
  const outcomes: Outcome[] = []
  const record = (id: string, errors: readonly string[]) =>
    outcomes.push({
      id,
      status: errors.length === 0 ? 'SUCCESS' : 'FAILURE',
      ...(errors.length > 0 && { errorMessage: errors.join('; ') }),
    })
  let original: string | number | undefined
  let sent: string | undefined
  // Hand-written wire fixture (ADR 0010, section 6): the SDK server always sets `resultType`.
  const noResultType = ({ rpc }: Recorded): Response | undefined => {
    if (rpc.method !== 'tools/call' || rpc.name !== 'test_mrtr_no_result_type') return undefined
    const retried = rpc.params.inputResponses !== undefined
    const kept = outcomes.filter(({ id }) => id !== CHECK.resultType)
    outcomes.splice(0, outcomes.length, ...kept)
    outcomes.push({
      id: CHECK.resultType,
      status: retried ? 'FAILURE' : 'SUCCESS',
      ...(retried && {
        errorMessage:
          'Client retried with inputResponses even though the result had no resultType (should default to complete)',
      }),
    })
    const text = retried ? 'unexpected-retry' : MRTR_TEXT.noResultType
    const result = { content: [{ type: 'text', text }] }
    return Response.json({
      jsonrpc: '2.0',
      id: rpc.id,
      result: retried ? { resultType: 'complete', ...result } : result,
    })
  }
  const server = scenarioServer({
    name: 'mrtr-mock-server',
    tools: MRTR_TOOLS,
    wire: noResultType,
    call: (name, _args, { id, inputResponses, requestState }) => {
      if (name === 'test_mrtr_echo_state') {
        if (inputResponses === undefined) {
          original = id
          sent = JSON.stringify({ nonce: 'nonce-1', originalId: id })
          return inputRequired({ confirm: ask(MRTR_TEXT.echoMessage) }, sent)
        }
        record(CHECK.echoed, [
          ...(requestState === undefined ? ['Client did not include requestState in retry'] : []),
          ...(requestState !== undefined && requestState !== sent
            ? [
                'requestState was not echoed back exactly — clients MUST NOT inspect, parse, or modify it',
              ]
            : []),
        ])
        record(
          CHECK.idDifferent,
          id === original ? [`JSON-RPC id is the same on retry (${id}) — MUST be different`] : [],
        )
        return textResult(MRTR_TEXT.echo)
      }
      if (name === 'test_mrtr_no_state') {
        if (inputResponses === undefined) {
          return inputRequired({ confirm: ask(MRTR_TEXT.noStateMessage) })
        }
        record(
          CHECK.noState,
          requestState === undefined
            ? []
            : [
                `Client included requestState ("${requestState}") but server did not send one — MUST NOT include it`,
              ],
        )
        return textResult(MRTR_TEXT.noState)
      }
      record(CHECK.isolation, [
        ...(inputResponses === undefined
          ? []
          : ["Unrelated tool call included inputResponses from another tool's MRTR flow"]),
        ...(requestState === undefined
          ? []
          : ["Unrelated tool call included requestState from another tool's MRTR flow"]),
      ])
      return textResult(MRTR_TEXT.unrelated)
    },
  })
  /** The scenario's `getChecks()`: a check never recorded fails. */
  const checks = (): readonly Outcome[] => [
    ...outcomes,
    ...Object.values(CHECK)
      .filter((id) => !outcomes.some((outcome) => outcome.id === id))
      .map(
        (id): Outcome => ({
          id,
          status: 'FAILURE',
          errorMessage: 'Tool was not called by client or MRTR flow not completed',
        }),
      ),
  ]
  return { server, checks }
}

const calling = (...names: string[]) => [
  callTurn(names.map((name) => ({ name, arguments: {} }))),
  textTurn('Done.'),
]

describe('the sep-2322-client-request-state scenario', () => {
  it('FR-CF3: given the sep-2322-client-request-state scenario, reproduced on the server, when runs are resumed approved, two of them in parallel, then every check of the scenario holds: the exact requestState echo, a new id, no requestState when absent, the parallel retries isolated, an answer without resultType never retried; that answer ends the call tool_failed', async () => {
    const { server, checks } = requestStateServer()
    const connection = await connectMcp({ url: MCP_URL, fetch: server.fetch })
    const echo = roundsAgent(connection.tools, calling('test_mrtr_echo_state'))
    const noState = roundsAgent(connection.tools, calling('test_mrtr_no_state'))
    const other = roundsAgent(
      connection.tools,
      calling('test_mrtr_unrelated', 'test_mrtr_no_result_type'),
    )
    const echoAsked = await echo.agent.run('Echo the state.').result
    const noStateAsked = await noState.agent.run('Use no state.').result
    expect([echoAsked.stopReason, noStateAsked.stopReason]).toEqual(['interrupted', 'interrupted'])

    const content = { confirmed: true }
    const finished = await Promise.all([
      resumeApproved(echo.agent, echoAsked.state ?? expect.fail('no state'), content),
      resumeApproved(noState.agent, noStateAsked.state ?? expect.fail('no state'), content),
      other.agent.run('Call the other tools.').result,
    ])
    await connection.close()

    expect(finished.map(({ stopReason }) => stopReason)).toEqual(['end', 'end', 'end'])
    expect(toolResultsIn(echo.model.requests[1])[0]?.output).toEqual([
      { type: 'text', text: MRTR_TEXT.echo },
    ])
    expect(toolResultsIn(noState.model.requests[1])[0]?.output).toEqual([
      { type: 'text', text: MRTR_TEXT.noState },
    ])
    // The 2026-07-28 schema requires resultType of servers on that version (amended during T5,
    // decisions 2026-12-02): the answer without it is sent once and ends the call tool_failed.
    const [unrelated, noResultType] = toolResultsIn(other.model.requests[1])
    expect(unrelated?.output).toEqual([{ type: 'text', text: MRTR_TEXT.unrelated }])
    expect(noResultType?.output).toMatchObject({ code: 'tool_failed' })
    expect(
      server.calls('tools/call').filter(({ rpc }) => rpc.name === 'test_mrtr_no_result_type'),
    ).toHaveLength(1)
    const verdict = (id: string) => (): true | string => {
      const outcome = checks().find((check) => check.id === id)
      if (outcome === undefined) return 'not recorded'
      return outcome.status === 'SUCCESS' || (outcome.errorMessage ?? outcome.status)
    }
    const { checks: fixture } = scenario('sep-2322-client-request-state')
    const verdicts = Object.fromEntries(fixture.map(({ id, name }) => [name, verdict(id)]))
    expect(failedChecks(fixture, verdicts)).toEqual([])
  })
})
