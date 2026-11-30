// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The plugin's two seams (M3 specification, criteria preamble). *Client*: the official AG-UI
// client, `HttpAgent` with `fetch: (url, init) => app.handle(new Request(url, init))`, which
// validates each event and the sequence; any verification error fails the test. *Raw*: a
// hand-built `RunAgentInput` posted with `app.handle`. Neither touches the global `fetch`.
import { type BaseEvent, HttpAgent, type RunAgentParameters } from '@ag-ui/client'

/** An application under test: anything with Elysia's `handle`. */
export type App = { handle(request: Request): Promise<Response> }

/** The origin of every request; the app answers it in process. */
export const ORIGIN = 'http://lugos.test'

/** The run route of the agent `name`. */
export const runUrl = (name: string) => `${ORIGIN}/agents/${name}/runs`

/** One run of the official client: its events and the error it failed with, if any. */
export type ClientRun = {
  readonly events: readonly BaseEvent[]
  readonly failure?: Error
}

/**
 * The official client for the agent `name` of `app`, on the thread `threadId`, sending
 * `headers`, with one user message. `signal`, when given, replaces the client's own on the
 * request the server sees, so that a test can abort it.
 */
export function clientFor(
  app: App,
  name: string,
  options: {
    readonly threadId?: string
    readonly headers?: Record<string, string>
    readonly signal?: AbortSignal
  } = {},
) {
  const { threadId = 't1', headers = {}, signal } = options
  const statuses: number[] = []
  const agent = new HttpAgent({
    url: runUrl(name),
    threadId,
    headers,
    fetch: async (url, init) => {
      const response = await app.handle(new Request(url, signal ? { ...init, signal } : init))
      statuses.push(response.status)
      return response
    },
  })
  agent.messages.push({ id: 'user-1', role: 'user', content: 'Hello' })

  /** Runs once and returns what the client saw, without throwing on a failed run. */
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
    const [failure] = failures
    return failure === undefined ? { events } : { events, failure }
  }

  /** Runs once; rejects with the client's error when the stream fails its verification. */
  async function run(parameters: RunAgentParameters): Promise<readonly BaseEvent[]> {
    const { events, failure } = await attempt(parameters)
    if (failure !== undefined) throw failure
    return events
  }

  return { agent, statuses, run, attempt }
}

/** A raw request to `path` with a JSON body, aborted by `signal`, sent as `actor` if given. */
export function rawRequest(
  path: string,
  body: unknown,
  options: { readonly signal?: AbortSignal; readonly actor?: string } = {},
): Request {
  const { signal, actor } = options
  return new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      ...(actor === undefined ? {} : { 'x-actor': actor }),
    },
    body: JSON.stringify(body),
    ...(signal === undefined ? {} : { signal }),
  })
}

/** A new-run `RunAgentInput` with one user message. */
export function newRunBody(runId: string, threadId = 't1') {
  return {
    threadId,
    runId,
    state: {},
    messages: [{ id: 'user-1', role: 'user', content: 'Hello' }],
    tools: [],
    context: [],
    forwardedProps: {},
  }
}

/** A resume `RunAgentInput`, as an editor answering through a raw request sends it. */
export function resumeBody(runId: string, resume: readonly unknown[], threadId = 't1') {
  return { threadId, runId, messages: [], tools: [], context: [], resume }
}

const isRecord = (value: unknown): value is { readonly [key: string]: unknown } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Splits an SSE body into its JSON texts. Throws unless the body is a sequence of frames, each
 * `data: ` + one JSON text + a blank line.
 */
function splitFrames(body: string): unknown[] {
  if (body === '') return []
  if (!body.endsWith('\n\n')) throw new Error('the body does not end with a blank line')
  return body
    .slice(0, -2)
    .split('\n\n')
    .map((frame) => {
      if (!frame.startsWith('data: ') || frame.includes('\n')) {
        throw new Error(`not a single-line data frame: ${JSON.stringify(frame)}`)
      }
      return JSON.parse(frame.slice('data: '.length))
    })
}

/**
 * The events of a raw response's body, as the official client reads them: the body is checked
 * frame by frame, then handed to `HttpAgent`, which validates each event against the AG-UI
 * schema and the sequence. Rejects on any verification error, or when the client does not
 * report every frame.
 */
export async function verifiedFrames(response: Response): Promise<readonly BaseEvent[]> {
  const text = await response.text()
  const frames = splitFrames(text)
  const [first] = frames
  const threadId = isRecord(first) && typeof first.threadId === 'string' ? first.threadId : 't'
  const runId = isRecord(first) && typeof first.runId === 'string' ? first.runId : 'r'
  const replay = {
    handle: async () => new Response(text, { headers: { 'content-type': 'text/event-stream' } }),
  }
  const events = await clientFor(replay, 'verify', { threadId }).run({ runId })
  if (events.length !== frames.length) {
    throw new Error(`the client reported ${events.length} of ${frames.length} frames`)
  }
  return events
}

/** The `type` of each event, as text. */
export const typesOf = (events: readonly { readonly type: unknown }[]) =>
  events.map((event) => String(event.type))

/** The interrupts listed by the `RUN_FINISHED` of `events`, if its outcome is `interrupt`. */
export function interruptsOf(events: readonly BaseEvent[]): readonly { readonly id: string }[] {
  const finished = events.find((event) => String(event.type) === 'RUN_FINISHED')
  const outcome = finished?.outcome
  if (!isRecord(outcome) || outcome.type !== 'interrupt') return []
  const listed = outcome.interrupts
  return Array.isArray(listed)
    ? listed.map((interrupt) => ({
        id: isRecord(interrupt) && typeof interrupt.id === 'string' ? interrupt.id : '',
      }))
    : []
}

/** The lugos run id that `RUN_STARTED` carries in `metadata.lugos.runId`. */
export function lugosRunIdOf(events: readonly BaseEvent[]): unknown {
  const started = events.find((event) => String(event.type) === 'RUN_STARTED')
  const lugos = started?.metadata?.lugos
  return isRecord(lugos) ? lugos.runId : undefined
}
