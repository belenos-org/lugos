// SPDX-License-Identifier: CECILL-C
// The shared client helper (M3 specification, criteria preamble): every stream a criterion
// serves is also read in process by the official AG-UI client, which validates each event and
// the sequence. Any verification error fails the test. `fetch` is passed as an option; the
// global one is never touched.
import { HttpAgent } from '@ag-ui/client'
import type { BaseEvent, Message } from '@ag-ui/core'
import { EventSchemas } from '@ag-ui/core/schemas'

/** What the official client saw of one run. */
export type ClientRun = {
  readonly events: readonly BaseEvent[]
  readonly messages: readonly Message[]
  readonly result: unknown
}

/** A request handler, such as the one `aguiHandler` returns. */
export type Handler = (request: Request) => Promise<Response>

/** The URL the client posts to; the handler answers it in process. */
export const RUN_URL = 'http://lugos.test/agents/assistant/runs'

/**
 * Runs the official client against `handler` with the thread `threadId`, the run `runId` and one
 * user message, `text`. Rejects with the client's error when the stream fails its verification.
 */
export async function runClient(
  handler: Handler,
  ids: { readonly threadId: string; readonly runId: string },
  options: { readonly text?: string; readonly signal?: AbortSignal } = {},
): Promise<ClientRun> {
  const { text = 'Hello', signal } = options
  const agent = new HttpAgent({
    url: RUN_URL,
    threadId: ids.threadId,
    // `signal` replaces the client's own, so that a test can abort the request the server sees.
    fetch: (url, init) => handler(new Request(url, signal ? { ...init, signal } : init)),
  })
  agent.messages.push({ id: 'user-1', role: 'user', content: text })
  const events: BaseEvent[] = []
  const failures: Error[] = []
  const done = await agent.runAgent(
    { runId: ids.runId },
    {
      onEvent: ({ event }) => {
        events.push(event)
      },
      onRunFailed: ({ error }) => {
        failures.push(error)
      },
    },
  )
  if (failures.length > 0) throw failures[0]
  return { events, messages: agent.messages, result: done.result }
}

/** A raw request with a JSON body, as the client would post it, aborted by `signal`. */
export function runRequest(body: unknown, signal?: AbortSignal): Request {
  return new Request(RUN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    ...(signal === undefined ? {} : { signal }),
  })
}

/** A `RunAgentInput` body with one user message. */
export function runBody(threadId: string, runId: string, text = 'Hello') {
  return {
    threadId,
    runId,
    state: {},
    messages: [{ id: 'user-1', role: 'user', content: text }],
    tools: [],
    context: [],
    forwardedProps: {},
  }
}

/**
 * Splits an SSE body into frames. Throws unless the body is a sequence of frames, each
 * `data: ` + one JSON text + a blank line, and unless every event passes the AG-UI schema.
 */
export function parseFrames(body: string): ReturnType<typeof EventSchemas.parse>[] {
  if (!body.endsWith('\n\n')) throw new Error('the body does not end with a blank line')
  return body
    .slice(0, -2)
    .split('\n\n')
    .map((frame) => {
      if (!frame.startsWith('data: ') || frame.includes('\n')) {
        throw new Error(`not a single-line data frame: ${JSON.stringify(frame)}`)
      }
      return EventSchemas.parse(JSON.parse(frame.slice('data: '.length)))
    })
}

/** The `type` of each event. */
export function typesOf(events: readonly { readonly type: string }[]): string[] {
  return events.map((event) => event.type)
}
