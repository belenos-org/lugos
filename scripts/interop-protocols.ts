// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/interop-protocols.ts write python | check
// The protocol interop of the `interop` stage (ADR 0024, sections 5 and 7; FR-PRO8). `write
// python`, in the uv 3.11 image, empties `conformance/out/python/ag-ui/` and runs the Python stream
// writer (`tests/conformance/test_write_streams.py` of `python/ag-ui`), which writes one SSE body
// per case, `<case>.sse`. `check`, in the Bun image, reads each body as the official AG-UI client
// does, through a recording `fetch` that answers its request with the body, and refuses: a frame
// other than `data: <json>` followed by a blank line (`framing.ts` of the reference); a top-level
// event field written `null`, since AG-UI 1.0 omits an absent field (the client converts some such
// fields silently); a stream whose last event is not RUN_FINISHED or RUN_ERROR, which the client
// accepts; any error the client reports while it verifies the events. Each problem names the file.
// A tree with no writer is skipped while M19 is not in exit; once `docs/context/plan.md` puts M19
// in exit or done, a missing writer is a problem, since it exists from M19 T4 on. Its output is its
// own (`interop-protocols: …`): the run writers of `interop-write.ts` are untouched. Exits 1 on any
// problem.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { waveStatuses } from './lib/parity.ts'

/** The Python writer of the streams, and where it writes them (git-ignored). */
export const STREAM_WRITER = 'python/ag-ui/tests/conformance/test_write_streams.py'
export const STREAMS = 'conformance/out/python/ag-ui'
/** The cases of FR-PRO8, one stream each. */
export const CASES = [
  'new-run',
  'run-error',
  'interrupt',
  'pending-answer',
  'resumed-run',
  'activity',
] as const
/** The line `check` prints when every stream passes. */
export const SUCCESS =
  'interop-protocols: the official AG-UI client reads every stream the python writer wrote'
/** The statuses in which the writer must be in the tree, as `check-parity` reads them. */
const ENFORCED = /^(?:in exit|done)\b/i
const TERMINAL = new Set(['RUN_FINISHED', 'RUN_ERROR'])
const FRAME = /^data: ([^\n]*)$/

type Event = Record<string, unknown>
const isEvent = (value: unknown): value is Event =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The events of an SSE body, or the problems of its framing and fields. */
function readFrames(body: string): { events: Event[]; problems: string[] } {
  const events: Event[] = []
  const problems: string[] = []
  const frames = body.split('\n\n')
  if (frames.at(-1) === '') frames.pop()
  else problems.push('the body does not end with a blank line')
  frames.forEach((frame, index) => {
    const data = FRAME.exec(frame)?.[1]
    let event: unknown
    try {
      event = data === undefined ? undefined : JSON.parse(data)
    } catch {
      event = undefined
    }
    if (!isEvent(event)) {
      problems.push(`frame ${index + 1} is not "data: <json>" followed by a blank line`)
      return
    }
    events.push(event)
    for (const [field, value] of Object.entries(event)) {
      if (value === null) {
        problems.push(
          `event ${index + 1} (${String(event.type)}) writes ${field} as null; an absent field is omitted`,
        )
      }
    }
  })
  return { events, problems }
}

/** What the official client reports while it reads `body`: each verification error. */
async function clientErrors(body: string, events: readonly Event[]): Promise<string[]> {
  const { HttpAgent } = await import('@ag-ui/client')
  const started = events.find((event) => event.type === 'RUN_STARTED')
  const threadId = typeof started?.threadId === 'string' ? started.threadId : 'thread'
  const runId = typeof started?.runId === 'string' ? started.runId : 'run'
  const requests: string[] = []
  const agent = new HttpAgent({
    url: 'http://lugos.test/agents/assistant/runs',
    threadId,
    fetch: async (url, init) => {
      requests.push(`${init?.method ?? 'GET'} ${String(url)}`)
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  const errors: string[] = []
  const failed = (error: unknown) => {
    const text = error instanceof Error ? error.message : String(error)
    if (!errors.includes(text)) errors.push(text)
  }
  const ended = events.at(-1)?.type === 'RUN_ERROR'
  // The client logs what it reports, and the problems below name it once, with the file.
  const { error: logError, warn: logWarning } = console
  console.error = () => {}
  console.warn = () => {}
  try {
    await agent.runAgent({ runId }, { onRunFailed: ({ error }) => failed(error) })
  } catch (error) {
    // The client rejects a run that ends RUN_ERROR as a failed run: that is the stream's own end.
    if (!ended) failed(error)
  } finally {
    console.error = logError
    console.warn = logWarning
  }
  if (requests.length !== 1) errors.push(`the client sent ${requests.length} requests, not one`)
  return errors.map((error) => `@ag-ui/client: ${error.replace(/\s+/g, ' ').trim()}`)
}

/** The problems of one stream file of the tree. */
export async function streamProblems(tree: string, file: string): Promise<string[]> {
  const body = readFileSync(join(tree, file), 'utf8')
  const { events, problems } = readFrames(body)
  const last = events.at(-1)?.type
  if (problems.length === 0 && !TERMINAL.has(String(last))) {
    problems.push(`the stream ends with ${String(last)}, not RUN_FINISHED or RUN_ERROR`)
  }
  if (problems.length === 0) problems.push(...(await clientErrors(body, events)))
  return problems.map((problem) => `${file}: ${problem}`)
}

/**
 * The problems of the tree's streams: with the writer in the tree, each case's stream, missing or
 * refused; without it, none (`skipped`) while M19 is not in exit, a stale output folder, and the
 * missing writer once the tree's plan puts M19 in exit or done.
 */
export async function checkStreams(
  tree: string,
): Promise<{ skipped: boolean; problems: string[] }> {
  const plan = join(tree, 'docs/context/plan.md')
  const m19 = existsSync(plan) ? waveStatuses(readFileSync(plan, 'utf8')).m19 : null
  const enforced = m19 !== null && ENFORCED.test(m19)
  if (!existsSync(join(tree, STREAM_WRITER))) {
    const problems: string[] = []
    if (enforced) {
      problems.push(
        `${STREAM_WRITER}: missing; M19 is in exit or done, so the python writer must write its streams`,
      )
    }
    if (existsSync(join(tree, STREAMS))) {
      problems.push(`${STREAMS}: files with no python stream writer in the tree; they are stale`)
    }
    return { skipped: !enforced && problems.length === 0, problems }
  }
  const problems: string[] = []
  for (const name of CASES) {
    const file = `${STREAMS}/${name}.sse`
    if (!existsSync(join(tree, file))) {
      problems.push(`${file}: missing; the python writer wrote no stream for this case`)
      continue
    }
    problems.push(...(await streamProblems(tree, file)))
  }
  return { skipped: false, problems }
}

/** Runs the Python stream writer of the tree, if any; whether it passed. */
function writePython(root: string): boolean {
  rmSync(join(root, STREAMS), { recursive: true, force: true })
  if (!existsSync(join(root, STREAM_WRITER))) {
    console.log('interop-protocols: no python stream writer in the tree yet')
    return true
  }
  console.log(`interop-protocols: write ${STREAM_WRITER}`)
  const result = spawnSync(
    join(root, 'python/.venv/bin/python'),
    [
      ...['-m', 'unittest', 'discover', '-s', 'tests', '-t', '.'],
      ...['-p', 'test_write_streams.py'],
    ],
    { cwd: join(root, 'python/ag-ui'), stdio: 'inherit' },
  )
  if (result.status !== 0) {
    console.error(`interop-protocols: ${STREAM_WRITER} failed (exit ${result.status})`)
  }
  return result.status === 0
}

if (import.meta.main) {
  const root = join(import.meta.dirname, '..')
  const [step, language] = process.argv.slice(2)
  if (step === 'write' && language === 'python') {
    process.exitCode = writePython(root) ? 0 : 1
  } else if (step === 'check') {
    const { skipped, problems } = await checkStreams(root)
    for (const problem of problems) console.error(`interop-protocols: ${problem}`)
    if (skipped) {
      console.log('interop-protocols: no python stream writer in the tree yet; nothing to check')
    } else if (problems.length === 0) console.log(SUCCESS)
    process.exitCode = problems.length === 0 ? 0 : 1
  } else {
    console.error('interop-protocols: write python or check')
    process.exitCode = 2
  }
}
