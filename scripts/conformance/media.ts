// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The media records of M20 (ADR 0025 §8, FR-MED14): two run records the reference writes as the
// run fixtures' writing process does, each a durable run interrupted for approval, under
// `conformance/fixtures/media/`. `user-image.json` holds an inline image in the run input;
// `tool-content.json` holds a tool result of kind `content`. They are no run fixtures: no port
// resumes them before the port wave, and the Python and Rust readers that predate it must refuse
// them (FR-MED16, `scripts/test/m20-python.check.ts` and `m20-rust.check.ts`).
//
// The port wave's media fixtures (M21 T2, ADR 0026 §3 to §6) are written by `mediaPortFixtures`,
// apart from `mediaFixtures`, whose list of two stays exact (FR-MED14; ADR 0026 §13, I1).
import type { RunRecord } from '@lugos/core'
import { canonicalize } from './canonical.ts'
import { budgetFile } from './media/budget.ts'
import { cacheKeysFile } from './media/cache-keys.ts'
import { contextFile } from './media/context.ts'
import { evalsFile } from './media/evals.ts'
import { partsFile } from './media/parts.ts'
import { requestsFile } from './media/requests.ts'
import { sealedFile } from './media/sealed.ts'
import { spansFile } from './media/spans.ts'
import { jsonFile, PNG } from './media/support.ts'
import { wireFile } from './media/wire.ts'
import type { RunSetup, RunTool } from './runs.ts'
import { generateRunFixture, writeRecord } from './runs.ts'
import { textTurn, toolTurn } from './scenarios/support.ts'

export { PNG }

const tool = (name: string, effect: RunTool['effect'], needsApproval?: true): RunTool => ({
  name,
  description: `The ${name} tool.`,
  inputSchema: { type: 'object' },
  effect,
  ...(needsApproval && { needsApproval }),
})

/** The run fixtures' two processes (`scenarios/runs.ts`): the second answers the approval. */
const FIRST = {
  clock: { start: 0, step: 1 },
  ids: { prefix: 'w-' },
  lease: { owner: 'first-process', clock: { start: 1000, step: 1 } },
} as const
const SECOND = {
  clock: { start: 0, step: 1 },
  ids: { prefix: 'r-' },
  lease: { owner: 'second-process', clock: { start: 100_000, step: 1 } },
} as const
const common = {
  agent: { name: 'publisher', budget: { maxSteps: 4 } },
  model: 'test:scripted',
  lease: { ms: 60_000 },
} as const

/** The two media cases, by file name under `conformance/fixtures/media/`. */
export const MEDIA_CASES: Readonly<Record<'user-image' | 'tool-content', RunSetup>> = {
  // An inline image in the run input; publish waits for approval.
  'user-image': {
    ...common,
    tools: [tool('publish', 'write', true)],
    write: {
      ...FIRST,
      input: [{ type: 'text', text: 'Publish this chart.' }, PNG],
      turns: [toolTurn([['c1', 'publish', '{}']])],
      calls: {},
    },
    resume: {
      ...SECOND,
      turns: [textTurn(['Published.'])],
      calls: { c1: { value: { url: '/posts/1' } } },
      answers: [{ c1: { answer: 'approved' } }],
    },
  },
  // `snap` returns tool content and settles; `send` waits for approval, so the result of `snap`
  // waits in the state's `toolResults`.
  'tool-content': {
    ...common,
    tools: [tool('snap', 'read'), tool('send', 'external', true)],
    write: {
      ...FIRST,
      input: 'Send the chart to ops.',
      turns: [
        toolTurn([
          ['c1', 'snap', '{}'],
          ['c2', 'send', '{"to":"ops"}'],
        ]),
      ],
      calls: { c1: { content: [PNG], output: 'chart' } },
    },
    resume: {
      ...SECOND,
      turns: [textTurn(['Sent.'])],
      calls: { c2: { value: 'sent' } },
      answers: [{ c2: { answer: 'approved' } }],
    },
  },
}

/** The media records, by path relative to the repository root, as canonical JSON. */
export async function mediaFixtures(): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  for (const [name, setup] of Object.entries(MEDIA_CASES)) {
    const written = await writeRecord(setup)
    if (written.result.stopReason !== 'interrupted') {
      throw new Error(`media/${name}: the writing run ended ${written.result.stopReason}`)
    }
    files.set(`conformance/fixtures/media/${name}.json`, `${canonicalize(written.record)}\n`)
  }
  return files
}

const MEDIA = 'conformance/fixtures/media'

/**
 * The port wave's media fixtures (M21 T2, ADR 0026 §3 to §6), by path relative to `repository`:
 * `parts`, `requests`, `budget`, `wire`, `spans`, `context`, `sealed`, `cache-keys` and `evals` (each
 * module of `media/` says what its file holds), and the two media cases in the run-fixture form
 * under `runs/<case>/` (`record.json` byte-equal to `<case>.json`, then `resume.json`,
 * `expected.jsonl` and `final-record.json`, as `runs.ts` writes `fixtures/runs/`), outside the
 * closed list of `fixtures/runs/` (ADR 0026 §6).
 */
export async function mediaPortFixtures(
  repository: string,
  pin: string,
): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  const records = new Map<string, RunRecord>()
  const twins = await mediaFixtures()
  for (const [name, setup] of Object.entries(MEDIA_CASES)) {
    const generated = await generateRunFixture(
      {
        source: 'packages/core/test/acceptance/interrupt-resume.test.ts',
        case: name,
        title: RUNS_TITLE,
        setup,
      },
      pin,
    )
    const record = generated.get('record.json') ?? ''
    if (record !== twins.get(`${MEDIA}/${name}.json`)) {
      throw new Error(`${MEDIA}/runs/${name}/record.json: differs from ${MEDIA}/${name}.json`)
    }
    records.set(`${name}.json`, JSON.parse(record))
    for (const [file, text] of generated) files.set(`${MEDIA}/runs/${name}/${file}`, text)
  }
  files.set(`${MEDIA}/parts.json`, jsonFile(await partsFile(pin)))
  files.set(`${MEDIA}/requests.json`, jsonFile(await requestsFile(repository, pin)))
  files.set(`${MEDIA}/budget.json`, jsonFile(await budgetFile(pin)))
  files.set(`${MEDIA}/wire.json`, jsonFile(await wireFile(pin, records)))
  files.set(`${MEDIA}/spans.json`, jsonFile(await spansFile(pin)))
  files.set(`${MEDIA}/context.json`, jsonFile(await contextFile(pin)))
  files.set(`${MEDIA}/sealed.json`, jsonFile(await sealedFile(pin)))
  files.set(`${MEDIA}/cache-keys.json`, jsonFile(await cacheKeysFile(pin)))
  files.set(`${MEDIA}/evals.json`, jsonFile(await evalsFile(pin)))
  return files
}

const RUNS_TITLE =
  'FR-MED14: given a durable run with an inline image in its input and tool content, interrupted for approval, when its state is serialized, round-tripped through JSON and resumed, then the state is version 1 and the resumed request holds both byte-equal'
