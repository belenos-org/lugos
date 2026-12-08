// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The claim of a resumed run given back when no work can have happened (ADR 0020, section 4):
// FR-FU6 and FR-FU7, through the package's entry point, with test agents whose streams are
// scripted, as an audited or durable run gives them, and save port doubles.
import type { AgentEvent, Approvals, RunHandle, SavePort, SerializedRunState } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { type AguiHandlerOptions, type AguiResume, aguiHandler } from '../../src/index.ts'
import { parseFrames, runBody, runRequest } from '../support/client.ts'
import { savePort } from '../support/save-port.ts'

const REQUEST_ID = 'request-publish'
const RUN_ID = 'run-1'

/** A run interrupted for approval on a `publish` tool call. */
const STORED: SerializedRunState = {
  version: 1,
  runId: RUN_ID,
  agent: 'assistant',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Publish it.' }] }],
  step: 1,
  usage: { inputTokens: 10, outputTokens: 5 },
  pendingToolCalls: [{ callId: 'call-publish', name: 'publish', input: '{}' }],
  toolResults: [],
  approvals: [
    {
      requestId: REQUEST_ID,
      reason: 'approval_required',
      call: { callId: 'call-publish', name: 'publish', input: '{}' },
      effect: 'write',
    },
  ],
}

/** A run interrupted by a `beforeModel` hook: its request is about no tool call. */
const BEFORE_MODEL: SerializedRunState = {
  ...STORED,
  pendingToolCalls: [],
  approvals: [{ requestId: REQUEST_ID, reason: 'review the next model call' }],
}

const APPROVED: Approvals = { [REQUEST_ID]: { answer: 'approved' } }
const DENIED: Approvals = { [REQUEST_ID]: { answer: 'denied' } }

const STARTED: AgentEvent = { type: 'run.started', runId: RUN_ID, agent: 'assistant' }
const USAGE: AgentEvent = { type: 'usage', usage: { inputTokens: 3, outputTokens: 0 } }
const refused = (code: string): AgentEvent => ({
  type: 'run.error',
  error: { name: 'LugosError', message: code, code },
})

/**
 * A test agent whose run first does `before` (as a resume runs its cleared tool calls before its
 * first event), then yields `events`, logging each event's type just before it yields it.
 */
function agentYielding(events: readonly AgentEvent[], log: string[], before = () => {}) {
  async function* stream(): AsyncGenerator<AgentEvent> {
    before()
    for (const event of events) {
      log.push(event.type)
      yield event
    }
  }
  const run = (): RunHandle => ({
    [Symbol.asyncIterator]: stream,
    result: Promise.resolve({ usage: { inputTokens: 0, outputTokens: 0 } }),
  })
  return { name: 'assistant', run }
}

/** The resume body the client posts: one resolved entry for the stored request. */
const resumeBody = () => ({
  ...runBody('t1', 'r2'),
  resume: [{ interruptId: REQUEST_ID, status: 'resolved' as const, payload: {} }],
})

type Served = { status: number; text: string; log: string[] }

/** Serves one resume of `resumed`, whose run is `agent`, and reads the whole response. */
async function serve(
  agent: AguiHandlerOptions['agent'],
  resumed: Omit<AguiResume, 'release'>,
  release: () => Promise<void>,
): Promise<{ status: number; text: string }> {
  const handler = aguiHandler({
    agent,
    start: () => ({ input: 'unused' }),
    resume: () => ({ ...resumed, release }),
  })
  const response = await handler(runRequest(resumeBody()))
  return { status: response.status, text: await response.text() }
}

/** Serves a resume whose run yields `events`, with a `release` that logs `released`. */
async function serveLogged(
  events: readonly AgentEvent[],
  resumed: Omit<AguiResume, 'release'>,
  before?: () => void,
): Promise<Served> {
  const log: string[] = []
  const release = async () => {
    log.push('released')
  }
  const served = await serve(agentYielding(events, log, before), resumed, release)
  return { ...served, log }
}

const durable = (): SavePort => savePort('durable', [])

describe('FR-FU6', () => {
  it('FR-FU6: given aguiHandler serving resumes with release whose run emits run.started, then only usage events or none, then run.error (codes audit_failed, run_store_failed, lease_lost), for a resume whose approvals approve no tool call, durable or not (a denial, or an approval of a request about no tool call), when each resume is served, then release is called exactly once, after the run emitted its terminal event; the client receives RUN_STARTED and RUN_ERROR with the code; and a release that rejects leaves the response unchanged', async () => {
    const resumes: Omit<AguiResume, 'release'>[] = [
      { resume: STORED, approvals: DENIED, durable: durable() },
      { resume: STORED, approvals: DENIED },
      { resume: BEFORE_MODEL, approvals: APPROVED },
    ]
    for (const code of ['audit_failed', 'run_store_failed', 'lease_lost']) {
      for (const between of [[], [USAGE], [USAGE, USAGE]]) {
        for (const resumed of resumes) {
          const events = [STARTED, ...between, refused(code)]
          const served = await serveLogged(events, resumed)

          expect(served.status).toBe(200)
          expect(served.log).toEqual([...events.map((event) => event.type), 'released'])
          const frames = parseFrames(served.text)
          // Each usage event is a CUSTOM frame of its own.
          const usage = between.map(() => 'CUSTOM')
          expect(frames.map((frame) => frame.type)).toEqual(['RUN_STARTED', ...usage, 'RUN_ERROR'])
          expect(frames.at(-1)).toMatchObject({ code })

          // The same resume with a release that rejects: the response is byte for byte the same.
          const rejected: string[] = []
          const failing = await serve(agentYielding(events, []), resumed, async () => {
            rejected.push('release failed')
            throw new Error('the store is down')
          })
          expect(rejected).toEqual(['release failed'])
          expect(failing).toEqual({ status: served.status, text: served.text })
        }
      }
    }
  })
})

describe('FR-FU7', () => {
  it('FR-FU7: given resumes served with release: a resume that approved a tool call, durable or not, refused by an audit sink before its first pull; the same resume whose approved tool ran and whose afterTool decision entry the sink refused; a resume whose run emits step.started or tool.result before run.error; one that finishes; one whose agent.run throws, when they are served, then release is not called in the first four, and the fifth awaits release, then answers 500', async () => {
    const approvedOnly = { resume: STORED, approvals: APPROVED }

    // Refused before its first pull: the handler cannot tell it from the next case. A durable
    // resume is no exception: its approved read tool may have run with nothing saved after the
    // claim, and a release would let a second resume run it again (lugos-1uq; decisions, 8 Dec,
    // "Maintainer: AG-UI release option A").
    const beforePull = await serveLogged([STARTED, refused('audit_failed')], approvedOnly)
    expect(beforePull.log).toEqual(['run.started', 'run.error'])
    const durableBeforePull = await serveLogged([STARTED, refused('audit_failed')], {
      ...approvedOnly,
      durable: durable(),
    })
    expect(durableBeforePull.log).toEqual(['run.started', 'run.error'])
    expect(parseFrames(beforePull.text).map((frame) => frame.type)).toEqual([
      'RUN_STARTED',
      'RUN_ERROR',
    ])

    // The approved tool ran, then the sink refused its `afterTool` decision entry, so the client
    // sees the same two events; releasing would let a second resume run the tool again.
    const executed: string[] = []
    const toolRan = await serveLogged([STARTED, refused('audit_failed')], approvedOnly, () => {
      executed.push('publish')
    })
    expect(executed).toEqual(['publish'])
    expect(toolRan.log).toEqual(['run.started', 'run.error'])
    expect(toolRan.text).toBe(beforePull.text)

    // Runs that made progress before their error, durable or approving no tool call.
    const progress: AgentEvent[] = [
      { type: 'step.started', step: 1 },
      {
        type: 'tool.result',
        result: { callId: 'call-publish', name: 'publish', kind: 'denied', output: 'denied' },
      },
    ]
    for (const resumed of [
      { resume: STORED, approvals: APPROVED, durable: durable() },
      { resume: STORED, approvals: DENIED },
    ]) {
      for (const event of progress) {
        const made = await serveLogged([STARTED, USAGE, event, refused('audit_failed')], resumed)
        expect(made.log).toEqual(['run.started', 'usage', event.type, 'run.error'])
      }
      const finished = await serveLogged(
        [STARTED, { type: 'run.finished', stopReason: 'denied' }],
        resumed,
      )
      expect(finished.log).toEqual(['run.started', 'run.finished'])
    }

    // agent.run throws: release is awaited, then 500, as before.
    const log: string[] = []
    const throwing = {
      name: 'assistant',
      run: (): never => {
        throw new Error('refused')
      },
    }
    const thrown = await serve(throwing, { resume: STORED, approvals: DENIED }, async () => {
      await Promise.resolve()
      log.push('released')
    })
    log.push(`answered ${thrown.status}`)
    expect(log).toEqual(['released', 'answered 500'])
  })
})
