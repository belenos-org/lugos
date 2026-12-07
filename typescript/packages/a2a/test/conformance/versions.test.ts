// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-ACF3: the TCK client requirements VER-CLIENT-001, VER-CLIENT-002 and CARD-CLIENT-001, and
// ACTS CLIENT-CAP-001, against the in-process server (ADR 0011, section 11): the version header,
// a patch version that must not affect negotiation, the selected interface's tenant, and no
// JSON-RPC method but `SendMessage`, over runs that complete, ask and resume, abort and fail.
import type { RunResult } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { connectA2a } from '../../src/index.ts'
import { tckExecutor } from '../support/executor.ts'
import { SEND_MESSAGE, testFetch } from '../support/fetch.ts'
import { callTurn, scriptedAgent, textTurn, untilDone } from '../support/runs.ts'
import {
  AGENT_URL,
  a2aServer,
  agentCard,
  CARD_URL,
  type JsonObject,
  jsonRpcInterface,
  RPC_URL,
} from '../support/server.ts'

/**
 * A card whose only usable interface is `RPC_URL` at `version`, after an HTTP+JSON interface and
 * a JSON-RPC 0.3 one that lugos must not select; `extra` adds fields to the usable interface.
 */
const card = (version: string, extra: JsonObject = {}): JsonObject =>
  agentCard({
    supportedInterfaces: [
      { url: `${AGENT_URL}/rest`, protocolBinding: 'HTTP+JSON', protocolVersion: '1.0' },
      jsonRpcInterface(`${AGENT_URL}/v03`, '0.3'),
      jsonRpcInterface(RPC_URL, version, extra),
    ],
  })

/** Connects to a server serving `served`, its SDK handler built on `handler`, and runs four flows. */
async function flows(served: JsonObject, handler: JsonObject) {
  const test = tckExecutor()
  const wire = testFetch(a2aServer({ card: served, handlerCard: handler, executor: test.executor }))
  const connection = await connectA2a({ url: AGENT_URL, fetch: wire.fetch, name: 'weather' })
  const run = (message: string, signal?: AbortSignal) =>
    scriptedAgent([connection.tool], [callTurn('weather', message), textTurn('Done.')]).agent.run(
      'Ask the remote agent.',
      signal === undefined ? {} : { signal },
    )

  const completed = await run('tck-complete-task weather').result
  const { agent } = scriptedAgent(
    [connection.tool],
    [callTurn('weather', 'tck-input-required weather'), textTurn('Done.')],
  )
  const resumed = await untilDone(agent, 'Ask the remote agent.', ['Paris'])

  const controller = new AbortController()
  const waiting = test.waiting()
  const inFlight = run('tck-wait', controller.signal)
  await Promise.race([waiting, inFlight.result])
  controller.abort(new Error('the caller stops'))
  const aborted: RunResult = await inFlight.result

  const failed = await run('tck-fail-task weather').result
  return { wire, completed, resumed, aborted, failed }
}

describe('the TCK client requirements and ACTS CLIENT-CAP-001', () => {
  it('FR-ACF3: given VER-CLIENT-001, VER-CLIENT-002, CARD-CLIENT-001 and CLIENT-CAP-001 on the server, a served card whose interface declares protocolVersion 1.0.1 and tenant t1, the SDK handler built on the same card declaring 1.0 (the adaptation of FR-ACF1), and a card with no tenant, when connectA2a and runs that complete a task, ask and are resumed until completion, are aborted in flight, and end on a failed task, then every recorded request, the card request and the resumed round included, carries A2A-Version exactly 1.0; the 1.0.1 interface is selected; with t1, every JSON-RPC request’s params.tenant is t1, and without, none holds tenant; every JSON-RPC method these runs sent is SendMessage', async () => {
    const withTenant = await flows(card('1.0.1', { tenant: 't1' }), card('1.0', { tenant: 't1' }))
    const withoutTenant = await flows(card('1.0'), card('1.0'))

    for (const { wire, completed, resumed, aborted, failed } of [withTenant, withoutTenant]) {
      expect(completed.stopReason).toBe('end')
      expect(resumed.asked).toEqual(['Which city?'])
      expect(resumed.result.stopReason).toBe('end')
      expect(aborted.stopReason).toBe('aborted')
      expect(failed.stopReason).toBe('end')

      // One card request, then complete, ask, resumed round, abort, fail: all to the selected interface.
      expect(wire.requests.map((recorded) => `${recorded.method} ${recorded.url.href}`)).toEqual([
        `GET ${CARD_URL}`,
        ...Array.from({ length: 5 }, () => `POST ${RPC_URL}`),
      ])
      expect(wire.requests.map((recorded) => recorded.headers.get('A2A-Version'))).toEqual(
        wire.requests.map(() => '1.0'),
      )
      const rpc = wire.requests.filter((recorded) => recorded.method === 'POST')
      expect(rpc.map((recorded) => recorded.rpcMethod)).toEqual(rpc.map(() => SEND_MESSAGE))
      expect(wire.refused).toEqual([])
    }

    const tenants = (flow: typeof withTenant) =>
      flow.wire.requests
        .filter((recorded) => recorded.method === 'POST')
        .map((recorded) => ('tenant' in recorded.params ? recorded.params.tenant : '(none)'))
    expect(tenants(withTenant)).toEqual(['t1', 't1', 't1', 't1', 't1'])
    expect(tenants(withoutTenant)).toEqual(['(none)', '(none)', '(none)', '(none)', '(none)'])
  })
})
