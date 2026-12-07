// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-CF5: the `json-schema-ref-no-deref` client scenario of the official conformance suite
// (SEP-2106; ADR 0010, section 8), ported in process: the official server SDK lists a tool whose
// `inputSchema` refers to a canary URL on the server's own origin; neither the caller's `fetch`
// nor any global network API is asked for it, and the model sees the `$ref` unchanged.
import { denyNetwork } from '@lugos/testing/deny-network'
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
import { callTurn, runAgent, textTurn } from './runs.ts'
import { CANARY_DOCUMENT, CANARY_PATH, refTool, scenario } from './scenarios.ts'

const CANARY_URL = new URL(CANARY_PATH, MCP_URL).href

/** Hand-written wire fixture (ADR 0010, section 6): the canary the scenario serves. */
const canary = ({ url }: Recorded): Response | undefined =>
  url.pathname === CANARY_PATH ? Response.json(CANARY_DOCUMENT) : undefined

describe('ported conformance scenarios: json-schema-ref-no-deref', () => {
  it('FR-CF5: given the json-schema-ref-no-deref scenario, a tool whose inputSchema holds a $ref to a URL, when connectMcp lists it and a run’s model receives and calls it, then the model’s tool definition holds the $ref unchanged and no request is made to its URL, as the recorded requests and denyNetwork show', async () => {
    const denial = denyNetwork()
    try {
      const listed = refTool(CANARY_URL)
      const server = scenarioServer({
        name: 'json-schema-ref-no-deref',
        tools: [listed],
        call: () => textResult('user u-1'),
        wire: canary,
      })
      const connection = await connectMcp({ url: MCP_URL, fetch: server.fetch })
      const run = await runAgent(connection.tools, [
        callTurn([{ name: 'lookup_user', arguments: { id: 'u-1' } }]),
        textTurn('Found.'),
      ])
      await connection.close()

      const canaryRequests = server.requests.filter(({ url }) => url.href === CANARY_URL)
      expect(
        failedChecks(scenario('json-schema-ref-no-deref').checks, {
          NoNetworkRefDereference: () =>
            server.calls('tools/list').length === 0
              ? 'Client did not call tools/list'
              : canaryRequests.length === 0 ||
                `Canary URL ${CANARY_PATH} was fetched ${canaryRequests.length} time(s)`,
        }),
      ).toEqual([])
      expect(server.requests.every(({ url }) => url.href === MCP_URL)).toBe(true)
      expect(denial.attempts).toEqual([])

      expect(connection.tools.map(({ inputSchema }) => inputSchema)).toEqual([listed.inputSchema])
      expect(run.model.requests[0]?.tools).toEqual([
        { name: listed.name, description: listed.description, inputSchema: listed.inputSchema },
      ])
      expect(toolResultsIn(run.model.requests[1]).map(({ kind }) => kind)).toEqual(['value'])
      expect(run.result.stopReason).toBe('end')
    } finally {
      denial.restore()
    }
  })
})
