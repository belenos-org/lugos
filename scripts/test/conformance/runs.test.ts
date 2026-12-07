// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG6 and the run-fixture part of FR-LANG5: the six run cases of ADR 0018, section 5, as
// `conformance/fixtures/runs/<case>/`. The reference resumes, recovers or reloads each record it
// wrote, with `resume.json`, and gives `expected.jsonl`, `final-record.json` and
// `final-conversation.json`; each write call runs at most once per idempotency key; the unsettled
// entry gives tool_outcome_unknown and no execution; the abort case ends aborted at once and its
// reload executes nothing; every run fixture is exact, and one whose permutations differ fails
// the generator. The pin is `PIN`, not a literal (ADR 0020 §1; amended in M16 T1, decisions,
// 7 Dec, "M16 evidence amendments").
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RunRecord } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { canonicalize } from '../../conformance/canonical.ts'
import { PIN } from '../../conformance/fixtures.ts'
import {
  type ConversationFile,
  type Execution,
  generateRunFixture,
  type RunScenario,
  type RunSetup,
  resumeRecord,
  writeRecord,
} from '../../conformance/runs.ts'
import { checkSchema } from '../../conformance/schema.ts'

const root = join(import.meta.dirname, '../../..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')
const RUNS = 'conformance/fixtures/runs'

/** The cases of ADR 0018, section 5: case 1 in three answers, case 3 at three save points. */
const CASES = [
  'abort-during-write',
  'approval-approved',
  'approval-denied',
  'approval-edited',
  'conversation',
  'elicitation',
  'kill-after-created',
  'kill-after-model',
  'kill-after-reply',
  'unknown-outcome',
]

type Header = RunSetup & { readonly source: string; readonly title: string; readonly order: string }
type SuiteFile = {
  readonly path: string
  readonly entries: readonly { readonly title?: string; readonly source?: string }[]
}

function fixture(name: string) {
  const folder = `${RUNS}/${name}`
  const optional = (file: string) =>
    existsSync(join(root, folder, file)) ? read(`${folder}/${file}`) : undefined
  const header: Header = JSON.parse(read(`${folder}/resume.json`))
  const conversationText = optional('conversation.json')
  return {
    header,
    recordText: read(`${folder}/record.json`),
    expected: read(`${folder}/expected.jsonl`),
    finalRecord: read(`${folder}/final-record.json`),
    conversationText,
    finalConversation: optional('final-conversation.json'),
  }
}

const lines = (text: string) => (text === '' ? [] : text.trimEnd().split('\n'))
const writeKeys = (setup: RunSetup, executions: readonly { tool: string; key: string }[]) => {
  const writing = new Set(
    setup.tools.filter((tool) => tool.effect !== 'read').map((tool) => tool.name),
  )
  return executions.filter((execution) => writing.has(execution.tool)).map(({ key }) => key)
}

describe('the run fixtures', () => {
  it('FR-LANG6: given the six run cases of ADR 0018 section 5 (approval of a write tool resumed approved, edited and denied; an elicitation; a kill after created, model and reply; a begun, unsettled write journal entry; a conversation run; an abort while a write call executes, the call settling after it), when the generator writes fixtures/runs/<case>/ and the reference resumes, recovers or reloads each record.json (with conversation.json) using resume.json, then the events equal expected.jsonl, the record final-record.json and the conversation final-conversation.json canonically; each write call ran at most once per idempotency key runId:step:index; the unsettled entry gives tool_outcome_unknown and no execution; the abort case ends aborted at once, discards the late result, ran the tool once and executes nothing on reload; every run fixture is exact', async () => {
    const present = readdirSync(join(root, RUNS)).sort()
    expect(present).toEqual(CASES)
    const schema = JSON.parse(read('conformance/schema/runs.schema.json'))
    const suite: { files: readonly SuiteFile[] } = JSON.parse(read('conformance/spec-suite.json'))

    for (const name of CASES) {
      const { header, recordText, expected, finalRecord, conversationText, finalConversation } =
        fixture(name)
      expect(checkSchema(schema, header), name).toEqual([])
      expect(header.order, name).toBe('exact')
      const titles = suite.files
        .find((file) => file.path === header.source)
        ?.entries.map((entry) => entry.title ?? entry.source)
      expect(titles, name).toContain(header.title)
      expect(conversationText !== undefined, name).toBe(header.conversation !== undefined)

      // The reference writes the same record again, then resumes the fixture's record.
      const written = await writeRecord(header)
      expect(`${canonicalize(written.record)}\n`, name).toBe(recordText)
      const record: RunRecord = JSON.parse(recordText)
      const conversation: ConversationFile | undefined =
        conversationText === undefined ? undefined : JSON.parse(conversationText)
      const resumed = await resumeRecord(header, record, conversation)
      expect(resumed.lines, name).toEqual(lines(expected))
      expect(`${canonicalize(resumed.record)}\n`, name).toBe(finalRecord)
      if (finalConversation !== undefined) {
        expect(`${canonicalize(resumed.conversation)}\n`, name).toBe(finalConversation)
      }

      // At most one execution of a write call per idempotency key, over both processes.
      const keys = writeKeys(header, [...written.executions, ...resumed.executions])
      expect(new Set(keys).size, name).toBe(keys.length)
      for (const key of keys) expect(key, name).toMatch(new RegExp(`^${record.runId}:\\d+:\\d+$`))

      const events = resumed.lines.map((line) => JSON.parse(line))
      const toolResults = events.filter((event) => event.type === 'tool.result')
      const publishes = (executions: readonly Execution[]) =>
        executions.filter((execution) => execution.tool === 'publish')
      switch (name) {
        case 'approval-approved':
        case 'approval-edited':
        case 'approval-denied': {
          expect(record.status).toBe('interrupted')
          expect(publishes(written.executions)).toEqual([])
          const ran = publishes(resumed.executions)
          if (name === 'approval-denied') {
            expect(ran).toEqual([])
            expect(toolResults.at(-1)?.result.kind).toBe('denied')
          } else {
            expect(ran).toHaveLength(1)
            const input = name === 'approval-edited' ? { post: 'edited' } : { post: 'draft' }
            expect(ran[0]?.input).toEqual(input)
          }
          break
        }
        case 'elicitation': {
          expect(record.state.approvals[0]?.elicitation).toBeDefined()
          expect(resumed.executions.map((execution) => execution.answer)).toEqual([{ name: 'Ada' }])
          break
        }
        case 'kill-after-created':
        case 'kill-after-model':
        case 'kill-after-reply': {
          const point = name.replace('kill-after-', '')
          expect(record.status).toBe('running')
          expect(record.state.saved).toEqual({ point })
          expect(record.lease).toBeDefined()
          break
        }
        case 'unknown-outcome': {
          expect(record.journal).toEqual([{ key: `${record.runId}:1:1` }])
          expect(publishes(written.executions)).toHaveLength(1)
          expect(publishes(resumed.executions)).toEqual([])
          expect(toolResults.at(-1)?.result.output.code).toBe('tool_outcome_unknown')
          break
        }
        case 'conversation': {
          const before: ConversationFile = JSON.parse(conversationText ?? 'null')
          const after: ConversationFile = JSON.parse(finalConversation ?? 'null')
          expect(before.exchanges).toEqual(header.conversation?.history)
          expect(after.exchanges.slice(0, -1)).toEqual(before.exchanges)
          expect(after.exchanges.at(-1)?.runId).toBe(record.runId)
          break
        }
        case 'abort-during-write': {
          expect(written.result.stopReason).toBe('aborted')
          expect(written.log).toEqual(['execute publish', 'result', 'settled publish'])
          expect(written.events.some((event) => event.type === 'tool.result')).toBe(false)
          expect(publishes(written.executions)).toHaveLength(1)
          expect(record.status).toBe('ended')
          expect(record.end).toEqual({ stopReason: 'aborted' })
          expect(resumed.lines).toEqual([])
          expect(resumed.executions).toEqual([])
          expect(finalRecord).toBe(recordText)
          break
        }
      }
      if (name !== 'abort-during-write') {
        expect(resumed.record.status, name).toBe('ended')
        expect(events.at(-1), name).toMatchObject({ result: { stopReason: 'end' } })
      }
    }
  })

  it('FR-LANG5: given a run fixture whose permutations differ, when the generator writes it, then it fails naming the case and the phase', async () => {
    const scenario: RunScenario = {
      source: 'packages/core/test/acceptance/recovery.test.ts',
      case: 'planted-two-writes',
      title:
        "FR-IK5: given the checkpoint of FR-IK4 with publish's entry without outcome; the same where publish declares idempotent: true, when they are resumed, then the first ends interrupted with one request whose outcomeUnknown.key is the entry's key, whose effect is write and whose call is publish's; execute did not run. Resumed approved (after a JSON round trip), publish executes once with the same key, its begin carrying attempt equal to the request's requestId; resumed denied with a reason, the model receives the tool error tool_outcome_unknown with that reason and execute never runs; resumed approved with an input, run throws LugosConfigError. The idempotent variant never interrupts and executes once with the same key",
      setup: {
        agent: { name: 'publisher', budget: { maxSteps: 3 } },
        model: 'test:scripted',
        tools: ['publish', 'archive'].map((name) => ({
          name,
          description: `The ${name} tool.`,
          inputSchema: { type: 'object' },
          effect: 'write',
        })),
        lease: { ms: 60_000 },
        write: {
          // Two write calls killed after the second begin: the journal lists the begun entries
          // in the order the calls passed their checks.
          turns: [
            [
              { type: 'tool-call', callId: 'c1', name: 'publish', input: '{}' },
              { type: 'tool-call', callId: 'c2', name: 'archive', input: '{}' },
              { type: 'finish', finishReason: { unified: 'tool-calls' } },
            ],
          ],
          calls: { c1: { value: 'published' }, c2: { value: 'archived' } },
          clock: { start: 0, step: 1 },
          ids: { prefix: 'w-' },
          lease: { owner: 'first', clock: { start: 1000, step: 1 } },
          input: 'Publish and archive.',
          kill: 'begin',
        },
        resume: {
          turns: [],
          calls: {},
          clock: { start: 0, step: 1 },
          ids: { prefix: 'r-' },
          lease: { owner: 'second', clock: { start: 200_000, step: 1 } },
          answers: [{}],
        },
      },
    }
    await expect(generateRunFixture(scenario, PIN)).rejects.toThrow(
      'packages/core/test/acceptance/recovery.test.ts#planted-two-writes: a run fixture must be exact, but its files depend on the order in which the calls complete their check phase',
    )
  })
})
