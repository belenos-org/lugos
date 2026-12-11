// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG5: the event fixtures (ADR 0018, section 4). Each header follows
// `conformance/schema/events.schema.json` and names an entry of the snapshot; the fixtures cover
// every core acceptance file, the four tools and the three wire formats; the reference's replay
// passes on every fixture and fails on an edited line; a fixture whose settle order is swapped
// passes in `per-step-multiset` mode and fails in `exact` mode; a scenario declared `exact` whose
// check-phase permutations alone differ fails the generator.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineAgent, type Tool } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import {
  type CodeScenario,
  compareEventLines,
  type DataScenario,
  generateFixture,
  replayFixture,
} from '../../conformance/events.ts'
import { extractEntries } from '../../conformance/extract.ts'
import { SCENARIOS } from '../../conformance/scenarios/index.ts'
import { checkSchema } from '../../conformance/schema.ts'
import { referenceFile } from '../../lib/layout.ts'
import { readWindow } from '../../lib/pin.ts'

const root = join(import.meta.dirname, '../../..')
const read = (path: string) => readFileSync(referenceFile(root, path), 'utf8')
const EVENTS = 'conformance/fixtures/events'

type Header = {
  readonly source: string
  readonly title: string
  readonly driver: 'data' | 'code'
  readonly order: string
  readonly setup: {
    readonly tools?: readonly { readonly calls: Record<string, Record<string, unknown>> }[]
    readonly model?: { readonly turns: readonly (readonly { readonly type: string }[])[] }
    readonly resume?: { readonly answers: Record<string, unknown> }
    readonly cassette?: string
    readonly format?: string
  }
}
type SuiteFile = {
  readonly path: string
  readonly entries: readonly { readonly title?: string; readonly source?: string }[]
}

/** Every event fixture, by path relative to the repository root. */
function fixturePaths(): string[] {
  const entries = (() => {
    try {
      return readdirSync(join(root, EVENTS), { recursive: true, withFileTypes: true })
    } catch {
      return []
    }
  })()
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
    .sort()
}

const headerOf = (text: string): Header => JSON.parse(text.slice(0, text.indexOf('\n')))

/** Two parallel read calls whose results the swapped fixture exchanges. */
const pair: DataScenario = {
  driver: 'data',
  source: 'packages/core/test/acceptance/tool-loop.test.ts',
  case: 'planted-pair',
  title:
    'FR-T2: given one model reply returns 3 tool calls with maxParallelTools: 2, when the tools run, then at most 2 run at the same time and tool.result events follow call order, even when completion order differs',
  setup: {
    agent: { name: 'a', budget: { maxSteps: 2 } },
    model: {
      id: 'test:scripted',
      turns: [
        [
          { type: 'tool-call', callId: 'call-a', name: 'a', input: '{}' },
          { type: 'tool-call', callId: 'call-b', name: 'b', input: '{}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
        [
          { type: 'text-delta', delta: 'done' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ],
    },
    tools: ['a', 'b'].map((name) => ({
      name,
      description: `The ${name} tool.`,
      inputSchema: { type: 'object' },
      effect: 'read',
      calls: { [`call-${name}`]: { value: name } },
    })),
    clock: { start: 0, step: 1 },
    ids: { prefix: 'id-' },
    input: 'Go',
  },
}

/**
 * Two calls whose results name the order in which they left the check phase, declared `exact`
 * (amended in M16 T12: the batch's interrupts no longer depend on that order, ADR 0020 §2).
 */
function misdeclared(): CodeScenario {
  const checked: string[] = []
  const tool = (name: string): Tool => ({
    name,
    description: `The ${name} tool.`,
    inputSchema: { type: 'object' },
    effect: 'write',
    validate: {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: async (value: unknown) => ({ value }),
      },
    },
    // A call executes once its check is released, so this records the check phase's order.
    execute: () => {
      checked.push(name)
      return checked.join(',')
    },
  })
  return {
    driver: 'code',
    source: 'packages/core/test/acceptance/interrupt-resume.test.ts',
    case: 'planted-misdeclared',
    title:
      'FR-I1: given a tool with needsApproval: true, called in a batch with a tool that needs no approval, when the model calls both, then the other tool runs; the run emits interrupt { request, state } and ends with interrupted; the approval tool does not run',
    exact: true,
    parallel: 2,
    setup: { ids: { prefix: 'id-' } },
    async run(harness) {
      checked.length = 0
      const agent = defineAgent({
        name: 'mailer',
        model: harness.scripted('test:scripted', [
          [
            { type: 'tool-call', callId: 'c1', name: 'send', input: '{}' },
            { type: 'tool-call', callId: 'c2', name: 'post', input: '{}' },
            { type: 'finish', finishReason: { unified: 'tool-calls' } },
          ],
        ]),
        tools: [harness.gate(tool('send')), harness.gate(tool('post'))],
        budget: { maxSteps: 1 },
        ...harness.settings(0, 1, 'id-'),
      })
      await harness.record(agent.run('Mail ops.'))
    },
  }
}

describe('the event fixtures', () => {
  it('FR-LANG5: given scripts/conformance/scenarios/ and the generator, when generate.ts writes fixtures/events/ under every pair of permutations of the check and execution phases, the replay test reruns each fixture, one event line is edited, a fixture whose settle order is swapped is compared in each mode, and a scenario whose check-phase permutations alone differ is declared exact, then each header follows events.schema.json, the 27 core acceptance files, defineTool validation, retrying, todoTool, agentTool and the three wire formats each have a fixture, every title is an entry of the snapshot, data stubs carry ranks and no asynchronous check, resume answers are keyed by tool call id, the replay passes and fails on the edited line, the swapped fixture passes per-step-multiset and fails exact, and the misdeclared scenario fails the generator', async () => {
    const schema = JSON.parse(read('conformance/schema/events.schema.json'))
    const suite: { files: readonly SuiteFile[] } = JSON.parse(read('conformance/spec-suite.json'))
    const paths = fixturePaths()
    const texts = new Map(paths.map((path) => [path, read(path)]))
    const headers = paths.map((path) => ({ path, header: headerOf(texts.get(path) ?? '') }))

    // Each header follows the schema and names an entry of the snapshot. While the pin window
    // is open, the snapshot leaves out a test file the window lists as new (ADR 0020 §1): its
    // fixture names an entry the generator extracts from the file as it is.
    const window = readWindow(root)
    for (const { path, header } of headers) {
      expect(checkSchema(schema, header), path).toEqual([])
      const file = suite.files.find((entry) => entry.path === header.source)
      const entries =
        file === undefined && header.source in window
          ? extractEntries(read(header.source)).entries
          : file?.entries
      const titles = entries?.map((entry) => ('title' in entry ? entry.title : entry.source))
      expect(titles, path).toContain(header.title)
    }

    // Data stubs: ranks, never times, no asynchronous check; resume answers by tool call id.
    for (const { path, header } of headers.filter(({ header }) => header.driver === 'data')) {
      const callIds = (header.setup.model?.turns ?? []).flatMap((turn) =>
        turn.flatMap((part) => ('callId' in part ? [String(part.callId)] : [])),
      )
      for (const tool of header.setup.tools ?? []) {
        expect(Object.keys(tool), path).not.toContain('validate')
        for (const call of Object.values(tool.calls)) {
          for (const key of Object.keys(call)) {
            expect(['value', 'error', 'throw', 'rank'], path).toContain(key)
          }
        }
      }
      for (const callId of Object.keys(header.setup.resume?.answers ?? {})) {
        expect(callIds, path).toContain(callId)
      }
    }

    // Coverage: every core acceptance file, the four tools and the three wire formats.
    const sources = new Set(headers.map(({ header }) => header.source))
    const acceptance = readdirSync(referenceFile(root, 'packages/core/test/acceptance'))
      .filter((name) => name.endsWith('.test.ts'))
      .map((name) => `packages/core/test/acceptance/${name}`)
    expect(acceptance).toHaveLength(27)
    for (const source of acceptance) expect([...sources], source).toContain(source)
    for (const source of [
      'packages/tools/test/usage/define-a-tool-from-a-schema.test.ts',
      'packages/tools/test/acceptance/retrying.test.ts',
      'packages/tools/test/acceptance/todo-tool.test.ts',
      'packages/tools/test/acceptance/agent-tool.test.ts',
    ]) {
      expect([...sources], source).toContain(source)
    }
    const formats = headers.flatMap(({ header }) =>
      header.setup.cassette === undefined ? [] : [header.setup.format],
    )
    expect([...new Set(formats)].sort()).toEqual(['chat', 'messages', 'responses'])

    // The replay passes on every fixture, and fails on an edited event line.
    for (const [path, text] of texts) {
      expect(await replayFixture(path, text, SCENARIOS), path).toEqual([])
    }
    const textRun = [...texts].find(([path]) => path.includes('/text-run/'))
    expect(textRun).toBeDefined()
    const [textRunPath, textRunText] = textRun ?? ['', '']
    const edited = textRunText.replace('"delta":"Hello"', '"delta":"Hullo"')
    expect(edited).not.toBe(textRunText)
    const problems = await replayFixture(textRunPath, edited, SCENARIOS)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('line 4')

    // A fixture with two parallel calls whose settle order is swapped.
    const generated = await generateFixture(pair)
    expect(generated.order).toBe('exact')
    const lines = generated.lines.slice(1)
    const first = lines.findIndex((line) => line.includes('"type":"tool.result"'))
    expect(lines[first + 1]).toContain('"type":"tool.result"')
    const swapped = [...lines]
    swapped[first] = lines[first + 1] ?? ''
    swapped[first + 1] = lines[first] ?? ''
    const options = { prefix: 'id-' }
    expect(compareEventLines(swapped, lines, { ...options, order: 'per-step-multiset' })).toEqual(
      [],
    )
    const exact = compareEventLines(swapped, lines, { ...options, order: 'exact' })
    expect(exact).toHaveLength(1)
    expect(exact[0]).toContain(`line ${first + 2}`)

    // A scenario declared exact whose check-phase permutations alone differ fails the generator.
    await expect(generateFixture(misdeclared())).rejects.toThrow(
      'packages/core/test/acceptance/interrupt-resume.test.ts#planted-misdeclared is declared exact, but its output depends on the order in which the calls complete their check phase',
    )
    // Undeclared, it still fails: each tool result names the order in which the checks completed,
    // so no per-step comparison could accept another order.
    const { exact: _, ...undeclared } = misdeclared()
    await expect(generateFixture(undeclared)).rejects.toThrow(
      'packages/core/test/acceptance/interrupt-resume.test.ts#planted-misdeclared: under check order 1,0 and execution order 0,1, line 3: no renaming of the ids maps the lines from there onto the fixture, per step',
    )
  })

  it('compares drawn ids through one renaming over the whole fixture', () => {
    const options = { prefix: 'id-', order: 'per-step-multiset' } as const
    const request = (call: string, id: string) =>
      `{"request":{"call":"${call}","requestId":"${id}"},"type":"interrupt"}`
    const answered = (id: string) =>
      `{"delta":"answered ${id}, key id-1:2:0","messageId":"id-4","type":"text.delta"}`
    const expected = [
      '{"agent":"a","runId":"id-1","type":"run.started"}',
      '{"step":1,"type":"step.started"}',
      request('c1', 'id-2'),
      request('c2', 'id-3'),
      '{"stopReason":"interrupted","type":"run.finished"}',
      '{"agent":"a","runId":"id-1","type":"run.started"}',
      '{"step":2,"type":"step.started"}',
      answered('id-2'),
      '{"output":"done","stopReason":"end","type":"run.finished"}',
      '{"result":{"output":"done","stopReason":"end"}}',
    ]
    // The two calls drew their request ids in the other order, and their interrupts came in the
    // other order: one renaming, id-2 for id-3 and back, maps every line onto the fixture, the
    // later step's mention of c1's request included.
    const renamed = [...expected]
    renamed[2] = request('c2', 'id-2')
    renamed[3] = request('c1', 'id-3')
    renamed[7] = answered('id-3')
    expect(compareEventLines(expected, renamed, options)).toEqual([])
    // An id that keeps its partner in one step but not in a later one fails.
    const inconsistent = [...renamed]
    inconsistent[7] = answered('id-2')
    expect(compareEventLines(expected, inconsistent, options)).toEqual([
      'line 8: no renaming of the ids maps the lines from there onto the fixture, per step',
    ])
    // In exact mode the renaming is the identity.
    expect(compareEventLines(expected, renamed, { ...options, order: 'exact' })).toEqual([
      `line 4: expected ${expected[2]}, got ${renamed[2]}`,
    ])
  })
})
