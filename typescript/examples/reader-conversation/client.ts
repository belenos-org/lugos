// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The official AG-UI client, run in process: `HttpAgent` with a `fetch` that hands each request
// to the app's `handle`. The client validates every event and the sequence; the global `fetch`
// is never touched. One client is one thread of one reader: each question is a new run on it,
// and an answer to a question the model asked is a resume.
import { type BaseEvent, buildResumeArray, HttpAgent, type RunAgentParameters } from '@ag-ui/client'

/** An application under test: anything with Elysia's `handle`. */
export type App = { handle(request: Request): Promise<Response> }

/** The origin of the in-process requests; the app answers them without a network. */
export const ORIGIN = 'http://reader.test'

/** The examples' stand-in for the application's session: the reader named by this header. */
export const READER_HEADER = 'x-reader'

/** The session of the examples: the reader of the `x-reader` header, if any. */
export const readerOf = (request: Request): string | undefined =>
  request.headers.get(READER_HEADER) ?? undefined

const isRecord = (value: unknown): value is { readonly [key: string]: unknown } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * What the client saw of one run: its events, the `result` of its `RUN_FINISHED` (the answer
 * card), the interrupts it ended with, and the error it failed with, if any, including a run
 * that did not end with `RUN_FINISHED`.
 */
export type ClientRun = {
  readonly events: readonly BaseEvent[]
  readonly result?: unknown
  readonly interrupts: readonly unknown[]
  readonly failure?: Error
}

/** The `RUN_FINISHED` fields of a run: its `result` and the interrupts of its outcome. */
function finished(events: readonly BaseEvent[]): Pick<ClientRun, 'result' | 'interrupts'> {
  const last: unknown = events.at(-1)
  if (!isRecord(last) || last.type !== 'RUN_FINISHED') return { interrupts: [] }
  const { outcome } = last
  const interrupts =
    isRecord(outcome) && Array.isArray(outcome.interrupts) ? outcome.interrupts : []
  return 'result' in last ? { result: last.result, interrupts } : { interrupts }
}

/** A client of the reader agent of `app`, on `threadId`, sent as `reader`. */
export function readerClient(
  app: App,
  options: { readonly threadId: string; readonly reader: string },
) {
  const agent = new HttpAgent({
    url: `${ORIGIN}/agents/reader/runs`,
    threadId: options.threadId,
    headers: { [READER_HEADER]: options.reader },
    fetch: (url, init) => app.handle(new Request(url, init)),
  })

  async function attempt(parameters: RunAgentParameters): Promise<ClientRun> {
    const events: BaseEvent[] = []
    const failures: Error[] = []
    await agent
      .runAgent(parameters, {
        onEvent: ({ event }) => {
          events.push(event)
        },
        onRunFailed: ({ error }) => {
          failures.push(error)
        },
      })
      .catch((error: unknown) => {
        failures.push(error instanceof Error ? error : new Error(String(error)))
      })
    const last = events.at(-1)
    if (last === undefined || String(last.type) !== 'RUN_FINISHED') {
      failures.push(new Error(`the run ended with ${String(last?.type)}`))
    }
    const [failure] = failures
    const seen = { events, ...finished(events) }
    return failure === undefined ? seen : { ...seen, failure }
  }

  return {
    agent,
    /** Asks `question` as a new run `runId` on the thread. */
    ask(question: string, runId: string): Promise<ClientRun> {
      agent.messages.push({ id: `user-${runId}`, role: 'user', content: question })
      return attempt({ runId })
    },
    /** Answers the pending interrupts, by id, with these payloads: a resume run `runId`. */
    answer(
      runId: string,
      payloads: { readonly [interruptId: string]: unknown },
    ): Promise<ClientRun> {
      const responses = Object.fromEntries(
        Object.entries(payloads).map(([id, payload]) => [
          id,
          { status: 'resolved' as const, payload },
        ]),
      )
      return attempt({ runId, resume: buildResumeArray(agent.pendingInterrupts, responses) })
    },
  }
}

/** Asks one question in a thread of its own, as the reader `reader`. */
export const ask = (app: App, question: string, runId: string): Promise<ClientRun> =>
  readerClient(app, { threadId: `thread-${runId}`, reader: 'reader' }).ask(question, runId)
