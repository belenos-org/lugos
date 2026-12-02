// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A server elicitation is an interrupt; the resume calls the tool again (ADR 0010, section 4):
// FR-MCP6, FR-MCP7 and FR-MCP8, against the official server SDK behind the caller's `fetch`, or
// a hand-written wire fixture where that SDK refuses to answer so (section 6).
import type { Tool as McpTool } from '@modelcontextprotocol/server'
import { describe, expect, it } from 'vitest'
import { connectMcp } from '../../src/index.ts'
import {
  MCP_URL,
  type Recorded,
  type ServerSpec,
  scenarioServer,
  textResult,
  toolResultsIn,
} from '../conformance/in-process-server.ts'
import {
  formRequest,
  inputRequired,
  roundsAgent,
  throughJson,
  untilDone,
  wireInputRequired,
  YES_NO,
} from '../conformance/rounds.ts'
import { callTurn, textTurn } from '../conformance/runs.ts'

const DEPLOY: McpTool = {
  name: 'deploy',
  description: 'Deploys a release.',
  inputSchema: { type: 'object', properties: { env: { type: 'string' } }, required: ['env'] },
}

const SCRIPT = [callTurn([{ name: 'deploy', arguments: { env: 'prod' } }]), textTurn('Done.')]

/** An opaque state that a client must echo byte for byte. */
const STATE = ' eyJub25jZSI6MX0=.sig {"not":"parsed"} '

const retryOf = ({ rpc }: Recorded) => ({
  inputResponses: rpc.params.inputResponses,
  requestState: rpc.params.requestState,
  hasState: 'requestState' in rpc.params,
})

describe('input-required rounds', () => {
  it('FR-MCP6: given a server whose tool answers input_required with one form elicitation and a requestState S, then completes with the answer, when a run calls it, the interrupt state goes through JSON, the connection is closed, a new connection lists the tools again, and the run resumes approved with content, then the run ends end with the tool’s result; the retry carries inputResponses { <key>: { action: accept, content } }, requestState exactly S and is a separate tools/call request on the new connection; the server ran the tool twice', async () => {
    let ran = 0
    const server = scenarioServer({
      name: 'deployer',
      tools: [DEPLOY],
      call: (_name, args, { inputResponses, requestState }) => {
        ran += 1
        if (inputResponses === undefined) {
          return inputRequired({ confirm: formRequest(`Deploy to ${args?.env}?`) }, STATE)
        }
        return textResult(`deployed after ${JSON.stringify(inputResponses)} with ${requestState}`)
      },
    })
    const first = await connectMcp({ url: MCP_URL, fetch: server.fetch })
    const before = roundsAgent(first.tools, SCRIPT)
    const interrupted = await before.agent.run('Deploy the release.').result
    const saved = JSON.stringify(interrupted.state)
    await first.close()

    expect(interrupted.stopReason).toBe('interrupted')
    const second = await connectMcp({ url: MCP_URL, fetch: server.fetch })
    const after = roundsAgent(second.tools, SCRIPT.slice(1))
    const state = throughJson(JSON.parse(saved))
    const [request] = state.approvals
    expect(request?.elicitation).toEqual({ message: 'Deploy to prod?', requestedSchema: YES_NO })
    const content = { ok: true }
    const approvals = { [request?.requestId ?? '']: { answer: 'approved' as const, content } }
    const result = await after.agent.run(undefined, { resume: state, approvals }).result
    await second.close()

    expect(result.stopReason).toBe('end')
    const answers = { confirm: { action: 'accept', content } }
    expect(
      toolResultsIn(after.model.requests[0]).map(({ kind, output }) => [kind, output]),
    ).toEqual([
      [
        'value',
        [{ type: 'text', text: `deployed after ${JSON.stringify(answers)} with ${STATE}` }],
      ],
    ])
    expect(server.calls('tools/list')).toHaveLength(2)
    const [call, retry, ...others] = server.calls('tools/call')
    expect(others).toEqual([])
    expect(call && retryOf(call)).toEqual({
      inputResponses: undefined,
      requestState: undefined,
      hasState: false,
    })
    expect(retry && retryOf(retry)).toEqual({
      inputResponses: answers,
      requestState: STATE,
      hasState: true,
    })
    expect(retry?.rpc.arguments).toEqual({ env: 'prod' })
    // JSON-RPC ids are scoped to a connection (amended during T5, decisions 2026-12-02): the
    // retry is a request of its own, sent after the new connection listed the tools.
    const [, relisted] = server.calls('tools/list')
    expect(
      relisted && retry && server.requests.indexOf(retry) > server.requests.indexOf(relisted),
    ).toBe(true)
    expect(ran).toBe(2)
  })

  it('FR-MCP7: given servers (hand-written where the SDK refuses) answering input_required with: two elicitations at once; no inputRequests and a requestState; a URL-mode elicitation; a sampling/createMessage request; a form schema with a nested object; more rounds than maxRounds, when runs call them, resuming approved each time they interrupt, then two elicitations give two interrupts in key order and one retry holding both answers; the bare requestState is retried at once without interrupt, and each such retry counts as a round; the URL mode, the sampling request, the bad schema and the extra round each end the call with tool_failed and no interrupt; no retry carries a requestState when the result had none', async () => {
    const content = { ok: true }
    const answer = { action: 'accept', content }
    const run = async (spec: Omit<ServerSpec, 'name' | 'tools'>, maxRounds = 10) => {
      const server = scenarioServer({ name: 'asking', tools: [DEPLOY], ...spec })
      const connection = await connectMcp({ url: MCP_URL, fetch: server.fetch, maxRounds })
      const { agent, model } = roundsAgent(connection.tools, SCRIPT)
      const { result, asked } = await untilDone(agent, 'Deploy the release.', content)
      await connection.close()
      expect(result.stopReason).toBe('end')
      const [output] = toolResultsIn(model.requests[1]).map(({ output }) => output)
      return { asked, output, retries: server.calls('tools/call').map(retryOf) }
    }

    // Two elicitations at once, listed out of key order and without a requestState.
    const two = await run({
      call: (_name, _args, { inputResponses }) =>
        inputResponses === undefined
          ? inputRequired({ second: formRequest('Second?'), first: formRequest('First?') })
          : textResult('both answered'),
    })
    expect(two.asked).toEqual(['First?', 'Second?'])
    expect(two.retries).toEqual([
      { inputResponses: undefined, requestState: undefined, hasState: false },
      {
        inputResponses: { first: answer, second: answer },
        requestState: undefined,
        hasState: false,
      },
    ])
    expect(two.output).toEqual([{ type: 'text', text: 'both answered' }])

    // No inputRequests and a requestState: retried at once, without interrupt.
    const bare = await run({
      call: (_name, _args, { requestState }) =>
        requestState === undefined ? inputRequired(undefined, 'step-1') : textResult('resumed'),
    })
    expect(bare.asked).toEqual([])
    expect(bare.retries).toEqual([
      { inputResponses: undefined, requestState: undefined, hasState: false },
      { inputResponses: undefined, requestState: 'step-1', hasState: true },
    ])
    expect(bare.output).toEqual([{ type: 'text', text: 'resumed' }])

    // Each immediate retry counts as a round: the third input_required passes maxRounds 2.
    const endless = await run(
      { call: (_name, _args, { requestState }) => inputRequired(undefined, `${requestState}+`) },
      2,
    )
    expect(endless.asked).toEqual([])
    expect(endless.retries.map(({ requestState }) => requestState)).toEqual([
      undefined,
      'undefined+',
      'undefined++',
    ])
    expect(endless.output).toMatchObject({ code: 'tool_failed' })

    // More rounds than maxRounds: the third ask ends the call, without a third interrupt.
    const rounds = await run({ call: () => inputRequired({ again: formRequest('Again?') }) }, 2)
    expect(rounds.asked).toEqual(['Again?', 'Again?'])
    expect(rounds.retries).toEqual([
      { inputResponses: undefined, requestState: undefined, hasState: false },
      { inputResponses: { again: answer }, requestState: undefined, hasState: false },
      { inputResponses: { again: answer }, requestState: undefined, hasState: false },
    ])
    expect(rounds.output).toMatchObject({ code: 'tool_failed' })

    // Hand-written wire fixtures: requests the client did not declare, and a nested form.
    const refused = {
      url: {
        method: 'elicitation/create',
        params: {
          mode: 'url',
          message: 'Sign in',
          url: 'https://example.invalid/login',
          elicitationId: 'e-1',
        },
      },
      sampling: {
        method: 'sampling/createMessage',
        params: {
          messages: [{ role: 'user', content: { type: 'text', text: 'Capital of France?' } }],
          maxTokens: 10,
        },
      },
      nested: {
        method: 'elicitation/create',
        params: {
          message: 'Where?',
          requestedSchema: {
            type: 'object',
            properties: { address: { type: 'object', properties: { city: { type: 'string' } } } },
          },
        },
      },
    }
    for (const [name, request] of Object.entries(refused)) {
      const failed = await run({
        call: () => textResult('never'),
        wire: wireInputRequired({ inputRequests: { [name]: request }, requestState: 'kept' }),
      })
      expect(failed.asked, name).toEqual([])
      expect(failed.retries, name).toHaveLength(1)
      expect(failed.output, name).toMatchObject({ code: 'tool_failed' })
    }
  })

  it('FR-MCP8: given a resumed approval whose content fails the form (written to the state without the desk), when the run resumes, then the call ends with an input_invalid error and no retry is sent', async () => {
    const server = scenarioServer({
      name: 'deployer',
      tools: [DEPLOY],
      call: (_name, _args, { inputResponses }) =>
        inputResponses === undefined
          ? inputRequired({ confirm: formRequest('Deploy?') }, STATE)
          : textResult('deployed'),
    })
    const connection = await connectMcp({ url: MCP_URL, fetch: server.fetch })
    const { agent, model } = roundsAgent(connection.tools, SCRIPT)
    const interrupted = await agent.run('Deploy the release.').result
    expect(interrupted.stopReason).toBe('interrupted')
    const state = throughJson(interrupted.state ?? expect.fail('no state'))
    const approvals = Object.fromEntries(
      state.approvals.map(({ requestId }) => [
        requestId,
        { answer: 'approved' as const, content: { ok: 'yes' } },
      ]),
    )
    const result = await agent.run(undefined, { resume: state, approvals }).result
    await connection.close()

    expect(result.stopReason).toBe('end')
    const [output] = toolResultsIn(model.requests[1]).map(({ output }) => output)
    expect(output).toMatchObject({ code: 'input_invalid' })
    expect(server.calls('tools/call')).toHaveLength(1)
  })
})
