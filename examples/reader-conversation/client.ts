// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The official AG-UI client, run in process: `HttpAgent` with a `fetch` that hands each request
// to the app's `handle`. The client validates every event and the sequence; the global `fetch`
// is never touched.
import { type BaseEvent, HttpAgent } from '@ag-ui/client'

/** An application under test: anything with Elysia's `handle`. */
export type App = { handle(request: Request): Promise<Response> }

/** The origin of the in-process requests; the app answers them without a network. */
export const ORIGIN = 'http://reader.test'

/**
 * What the client saw of one run: its events, the text of its assistant messages, and the error
 * it failed with, if any, including a run that did not end with `RUN_FINISHED`.
 */
export type ClientRun = {
  readonly events: readonly BaseEvent[]
  readonly answer: string
  readonly failure?: Error
}

/** Asks `question` to the reader agent of `app` through the official client. */
export async function ask(app: App, question: string, runId: string): Promise<ClientRun> {
  const agent = new HttpAgent({
    url: `${ORIGIN}/agents/reader/runs`,
    threadId: `thread-${runId}`,
    fetch: (url, init) => app.handle(new Request(url, init)),
  })
  agent.messages.push({ id: 'user-1', role: 'user', content: question })
  const events: BaseEvent[] = []
  const failures: Error[] = []
  await agent
    .runAgent(
      { runId },
      {
        onEvent: ({ event }) => {
          events.push(event)
        },
        onRunFailed: ({ error }) => {
          failures.push(error)
        },
      },
    )
    .catch((error: unknown) => {
      failures.push(error instanceof Error ? error : new Error(String(error)))
    })
  const answer = agent.messages
    .flatMap((message) =>
      message.role === 'assistant' && typeof message.content === 'string' ? [message.content] : [],
    )
    .join('\n')
  const last = events.at(-1)
  if (last === undefined || String(last.type) !== 'RUN_FINISHED') {
    failures.push(new Error(`the run ended with ${String(last?.type)}`))
  }
  const [failure] = failures
  return failure === undefined ? { events, answer } : { events, answer, failure }
}
