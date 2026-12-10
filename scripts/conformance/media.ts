// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The media records of M20 (ADR 0025 §8, FR-MED14): two run records the reference writes as the
// run fixtures' writing process does, each a durable run interrupted for approval, under
// `conformance/fixtures/media/`. `user-image.json` holds an inline image in the run input;
// `tool-content.json` holds a tool result of kind `content`. They are no run fixtures: no port
// resumes them before the port wave, and the Python and Rust readers that predate it must refuse
// them (FR-MED16, `scripts/test/m20-python.check.ts` and `m20-rust.check.ts`).
import type { ImagePart } from '@lugos/core'
import { canonicalize } from './canonical.ts'
import type { RunSetup, RunTool } from './runs.ts'
import { writeRecord } from './runs.ts'
import { textTurn, toolTurn } from './scenarios/support.ts'

/** A real 1×1 PNG, the same bytes as the core tests' image (`core/test/support/media.ts`). */
export const PNG = {
  type: 'image',
  mediaType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
} as const satisfies ImagePart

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
