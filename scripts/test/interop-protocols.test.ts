// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-PRO8 (ADR 0024 §5 and §7), the part of M19 T1: the protocol interop of the `interop` stage.
// `scripts/interop-protocols.ts write python` runs the Python stream writer in the uv image, which
// writes one SSE body per case under `conformance/out/python/ag-ui/`; `check`, in the Bun image,
// has the official AG-UI client read each body through a recording `fetch` and refuses a frame
// other than `data: <json>\n\n`, a top-level field written `null` (an absent field is omitted), a
// stream that does not end with RUN_FINISHED or RUN_ERROR, and any verification error of the
// client, each naming the file. Planted streams stand in for the writer, which M19 T4 adds; with
// no writer the check skips until M19 is in exit. A new file and two new lines of the stage, so
// that `interop-write.ts`, `interop-writers.test.ts` and `interop-stage.test.ts` stay unchanged.
import { spawnSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CASES, checkStreams, STREAM_WRITER, STREAMS, SUCCESS } from '../interop-protocols.ts'

const root = join(import.meta.dirname, '../..')

const trees: string[] = []
afterEach(() => {
  for (const tree of trees.splice(0)) rmSync(tree, { recursive: true, force: true })
})

type Event = Record<string, unknown>
const RUN = { threadId: 'thread-1', runId: 'run-1' }
/** A faithful stream: a run that streams one assistant message and finishes. */
const FAITHFUL: readonly Event[] = [
  { type: 'RUN_STARTED', ...RUN },
  { type: 'TEXT_MESSAGE_START', messageId: 'm-1', role: 'assistant' },
  { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-1', delta: 'Hello' },
  { type: 'TEXT_MESSAGE_END', messageId: 'm-1' },
  { type: 'RUN_FINISHED', ...RUN },
]
/** A faithful run error. */
const FAILED: readonly Event[] = [
  { type: 'RUN_STARTED', ...RUN },
  { type: 'RUN_ERROR', message: 'The model call failed.', code: 'model_failed' },
]
const frames = (events: readonly Event[]) =>
  events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')

/**
 * A tree holding the script and what it reads, a plan with M19 at `status`, and, unless `writer`
 * is false, the Python writer and one faithful stream per case.
 */
function plantedTree(status: string, writer = true): string {
  const path = mkdtempSync(join(tmpdir(), 'lugos-interop-protocols-'))
  trees.push(path)
  cpSync(join(root, 'scripts/lib'), join(path, 'scripts/lib'), { recursive: true })
  cpSync(join(root, 'scripts/interop-protocols.ts'), join(path, 'scripts/interop-protocols.ts'))
  symlinkSync(join(root, 'node_modules'), join(path, 'node_modules'))
  mkdirSync(join(path, 'docs/context'), { recursive: true })
  writeFileSync(
    join(path, 'docs/context/plan.md'),
    `# Plan\n\n## M19 — specification\n\n**Status:** ${status}\n`,
  )
  if (writer) {
    mkdirSync(join(path, STREAM_WRITER, '..'), { recursive: true })
    writeFileSync(join(path, STREAM_WRITER), '')
    mkdirSync(join(path, STREAMS), { recursive: true })
    for (const name of CASES) {
      writeFileSync(
        join(path, STREAMS, `${name}.sse`),
        frames(name === 'run-error' ? FAILED : FAITHFUL),
      )
    }
  }
  return path
}
const put = (tree: string, name: string, body: string) =>
  writeFileSync(join(tree, STREAMS, `${name}.sse`), body)

/** Runs the check half of the script in the tree, as `scripts/ci-local.sh interop` does. */
function check(path: string) {
  const run = spawnSync(process.execPath, ['scripts/interop-protocols.ts', 'check'], {
    cwd: path,
    encoding: 'utf8',
  })
  return { status: run.status, stdout: run.stdout, stderr: run.stderr }
}

describe('the protocol interop of the interop stage', () => {
  it('FR-PRO8: given SSE streams written for each case, faithful or planted with a null optional field, a missing RUN_FINISHED, a frame that is not data: <json>, an event the official client refuses, or a case left out, when interop-protocols.ts check runs, then the faithful streams pass the official client and each planted one fails naming its file', async () => {
    expect(CASES).toEqual([
      'new-run',
      'run-error',
      'interrupt',
      'pending-answer',
      'resumed-run',
      'activity',
    ])
    const faithful = plantedTree('in progress (2026-12-10)')
    expect(await checkStreams(faithful)).toEqual({ skipped: false, problems: [] })
    const passed = check(faithful)
    expect([passed.status, passed.stderr, passed.stdout.trim()]).toEqual([0, '', SUCCESS])

    const file = (name: string) => `${STREAMS}/${name}.sse`
    const tree = plantedTree('in progress (2026-12-10)')
    put(tree, 'new-run', frames([{ ...FAITHFUL[0], parentRunId: null }, ...FAITHFUL.slice(1)]))
    put(tree, 'interrupt', frames(FAITHFUL.slice(0, 4)))
    put(
      tree,
      'pending-answer',
      `${frames(FAITHFUL.slice(0, 1))}event: ping\n\n${frames(FAITHFUL.slice(1))}`,
    )
    put(tree, 'resumed-run', frames([FAITHFUL[0] ?? {}, ...FAITHFUL.slice(2)]))
    rmSync(join(tree, file('activity')))
    const { problems } = await checkStreams(tree)
    expect(problems).toEqual([
      `${file('new-run')}: event 1 (RUN_STARTED) writes parentRunId as null; an absent field is omitted`,
      `${file('interrupt')}: the stream ends with TEXT_MESSAGE_END, not RUN_FINISHED or RUN_ERROR`,
      `${file('pending-answer')}: frame 2 is not "data: <json>" followed by a blank line`,
      expect.stringMatching(
        new RegExp(`^${file('resumed-run').replaceAll('.', '\\.')}: @ag-ui/client: .+`),
      ),
      `${file('activity')}: missing; the python writer wrote no stream for this case`,
    ])
    const failed = check(tree)
    expect([failed.status, failed.stdout]).toEqual([1, ''])
    expect(failed.stderr.trim().split('\n')).toEqual(
      problems.map((problem) => `interop-protocols: ${problem}`),
    )
  }, 60_000)

  it('FR-PRO8: given no Python stream writer, when the check runs, then it skips while M19 is not in exit and fails naming the writer once M19 is in exit or done, and a stale output folder fails', async () => {
    const proposed = plantedTree('in progress (2026-12-10)', false)
    expect(await checkStreams(proposed)).toEqual({ skipped: true, problems: [] })
    const skipped = check(proposed)
    expect([skipped.status, skipped.stderr, skipped.stdout.trim()]).toEqual([
      0,
      '',
      'interop-protocols: no python stream writer in the tree yet; nothing to check',
    ])
    mkdirSync(join(proposed, STREAMS), { recursive: true })
    expect((await checkStreams(proposed)).problems).toEqual([
      `${STREAMS}: files with no python stream writer in the tree; they are stale`,
    ])
    for (const status of ['in exit (2026-12-30)', 'done (2026-12-31)']) {
      expect(await checkStreams(plantedTree(status, false))).toEqual({
        skipped: false,
        problems: [
          `${STREAM_WRITER}: missing; M19 is in exit or done, so the python writer must write its streams`,
        ],
      })
    }
  }, 60_000)

  it('FR-PRO8: given the interop stage of scripts/ci-local.sh, when the protocol case is added, then the earlier lines are unchanged and it ends with the Python writer in the uv image, then the check in the Bun image', () => {
    const script = readFileSync(join(root, 'scripts/ci-local.sh'), 'utf8')
    const stage = /^interop\(\) \{\n([\s\S]*?)\n\}$/m.exec(script)?.[1] ?? ''
    const lines = stage.split('\n').filter((line) => line.includes('interop-protocols.ts'))
    expect(lines).toEqual([
      '  run --network=none "$UV311_IMAGE" .cache/bin/bun scripts/interop-protocols.ts write python',
      '  run --network=none "$BUN_IMAGE" bun scripts/interop-protocols.ts check',
    ])
    expect(stage.trimEnd().endsWith(lines.join('\n'))).toBe(true)
  })
})
