// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The A2A fixtures (ADR 0024, section 7; FR-PRO4, FR-PRO15): the reference's exchanges with the
// official JS server (`@a2a-js/sdk` behind the test-support adapter `packages/a2a/test/support/
// server.ts` and its executor of the TCK behaviours), and with the ACTS `CLIENT-PARSE` golden
// payloads of `packages/a2a/test/conformance/fixture.ts`, served after a fixed card by the
// hand-written wire fixture of `test/support/wire.ts`, as `client-parse.test.ts` serves them.
// Each file `a2a/exchanges/<case>.json` holds the exchanges in the form of `exchanges.ts` (the
// card's `GET`, then each `SendMessage`), the tool the connection returned, the scripted model
// turns and, for each run, its stop reason, the tool results its model received and the questions
// it asked. The SDK server draws its task, context and message ids from `crypto.randomUUID`;
// while the generator runs it they are sequential (`00000000-0000-4000-8000-<n>`), so that the
// exchanges are the same bytes at each run.
import { connectA2a } from '@lugos/a2a'
import type { JsonValue, RunResult, Tool } from '@lugos/core'
import {
  applicable,
  ENTRIES,
  served,
} from '../../../typescript/packages/a2a/test/conformance/fixture.ts'
import { tckExecutor } from '../../../typescript/packages/a2a/test/support/executor.ts'
import { testFetch } from '../../../typescript/packages/a2a/test/support/fetch.ts'
import {
  callTurn,
  resumeApproved,
  scriptedAgent,
  textTurn,
  toolResultsIn,
} from '../../../typescript/packages/a2a/test/support/runs.ts'
import {
  AGENT_URL,
  a2aServer,
  agentCard,
  type Handler,
} from '../../../typescript/packages/a2a/test/support/server.ts'
import { wireFixture } from '../../../typescript/packages/a2a/test/support/wire.ts'
import { type Exchange, recording } from './exchanges.ts'

export const A2A_EXCHANGES = 'conformance/fixtures/a2a/exchanges'
/** The headers every connection sends, read at each request. */
export const A2A_HEADERS = { Authorization: 'Bearer test-token' }
/** The tool's name, given to `connectA2a`. */
const NAME = 'weather'
/** The question the model sends the remote agent. */
const QUESTION = 'What is the weather?'

/** Runs `generate` with `crypto.randomUUID` drawing sequential ids, then restores it. */
export async function withSequentialUuids<T>(generate: () => Promise<T>): Promise<T> {
  const own = Object.getOwnPropertyDescriptor(crypto, 'randomUUID')
  let count = 0
  const next = () => {
    count += 1
    return `00000000-0000-4000-8000-${count.toString(16).padStart(12, '0')}` as const
  }
  Object.defineProperty(crypto, 'randomUUID', { value: next, configurable: true, writable: true })
  try {
    return await generate()
  } finally {
    if (own === undefined) Reflect.deleteProperty(crypto, 'randomUUID')
    else Object.defineProperty(crypto, 'randomUUID', own)
  }
}

type RunSummary = {
  readonly stopReason: RunResult['stopReason']
  readonly toolResults: JsonValue
  readonly asked: readonly string[]
}

const plain = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value ?? null))

const summary = (result: RunResult, results: unknown): RunSummary => ({
  stopReason: result.stopReason,
  toolResults: plain(results),
  asked: (result.state?.approvals ?? []).map(({ elicitation }) => elicitation?.message ?? ''),
})

const toolOf = ({ name, description, inputSchema, effect }: Tool) => ({
  name,
  description,
  inputSchema,
  effect: effect ?? null,
})

type CaseRecord = {
  readonly source: string
  readonly exchanges: readonly Exchange[]
  readonly tool: unknown
  readonly script: JsonValue
  readonly runs: readonly RunSummary[]
  readonly answer?: JsonValue
}

/**
 * One connection to `handler` and one run whose model calls the tool with `message`; while
 * the run interrupts, it is resumed approved with each of `answers` in turn, through JSON, as a
 * restarted process resumes it (`test/support/runs.ts`).
 */
async function oneCase(
  source: string,
  handler: Handler,
  message: string,
  answers: readonly JsonValue[] = [],
): Promise<CaseRecord> {
  const { fetch, exchanges } = recording(testFetch(handler).fetch)
  const connection = await connectA2a({
    url: AGENT_URL,
    fetch,
    headers: () => A2A_HEADERS,
    name: NAME,
  })
  const script = [callTurn(NAME, message), textTurn('Done.')]
  const { agent, model } = scriptedAgent([connection.tool], script)
  const runs: RunSummary[] = []
  let result = await agent.run('Ask the remote agent.').result
  let calls = 1
  runs.push(summary(result, toolResultsIn(model.requests[calls])))
  for (const answer of answers) {
    if (result.state === undefined) throw new Error(`${source}: the run did not interrupt`)
    result = await resumeApproved(agent, result.state, answer)
    calls += 1
    runs.push(summary(result, toolResultsIn(model.requests[calls - 1])))
  }
  return {
    source,
    exchanges,
    tool: toolOf(connection.tool),
    script: plain(script),
    runs,
    ...(answers.length > 0 && { answer: plain(answers) }),
  }
}

/** A run against the official JS server whose message starts with `behaviour`. */
const behaviourCase = (source: string, behaviour: string, answers?: readonly JsonValue[]) =>
  oneCase(
    source,
    a2aServer({ card: agentCard(), executor: tckExecutor().executor }),
    behaviour,
    answers,
  )

const EXECUTE = 'packages/a2a/test/acceptance/execute.test.ts'
const ROUNDS = 'packages/a2a/test/acceptance/rounds.test.ts'
const PARSE = 'packages/a2a/test/conformance/client-parse.test.ts'

/** The A2A fixture files, by path. */
export async function a2aFixtures(pin: string): Promise<Map<string, unknown>> {
  return withSequentialUuids(async () => {
    const cases: [string, CaseRecord][] = [
      ['message', await behaviourCase(EXECUTE, 'tck-message-response')],
      ['completed', await behaviourCase(EXECUTE, 'tck-complete-task')],
      ['failed', await behaviourCase(EXECUTE, 'tck-fail-task')],
      ['rejected', await behaviourCase(EXECUTE, 'tck-reject-task')],
      ['input-required', await behaviourCase(ROUNDS, 'tck-input-required', [{ reply: 'Paris' }])],
    ]
    for (const entry of ENTRIES) {
      if (!entry.applicable || !entry.id.startsWith('CLIENT-PARSE-')) continue
      const handler = wireFixture(AGENT_URL, agentCard(), [served(applicable(entry.id))])
      cases.push([entry.id.toLowerCase(), await oneCase(PARSE, handler, QUESTION)])
    }
    const files = new Map<string, unknown>()
    for (const [name, record] of cases) {
      files.set(`${A2A_EXCHANGES}/${name}.json`, {
        pin,
        version: 1,
        case: name,
        url: AGENT_URL,
        headers: A2A_HEADERS,
        ...record,
      })
    }
    return files
  })
}
