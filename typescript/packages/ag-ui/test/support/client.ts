// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The shared client helper (M3 specification, criteria preamble): every stream a criterion
// serves is also read in process by the official AG-UI client, which validates each event and
// the sequence. Any verification error fails the test. `fetch` is passed as an option; the
// global one is never touched.
import { HttpAgent } from '@ag-ui/client'
import type { BaseEvent, Context, Message, ResumeEntry, Tool } from '@ag-ui/core'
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

/** What the client sends besides its ids: one user message `text` unless `messages` is given. */
export type ClientInput = {
  readonly text?: string
  readonly messages?: readonly Message[]
  readonly tools?: readonly Tool[]
  readonly context?: readonly Context[]
  readonly state?: unknown
  readonly resume?: readonly ResumeEntry[]
  /** Replaces the client's own signal, so that a test can abort the request the server sees. */
  readonly signal?: AbortSignal
}

/**
 * Runs the official client against `handler` with the thread `threadId` and the run `runId`.
 * Rejects with the client's error when the stream fails its verification.
 */
export async function runClient(
  handler: Handler,
  ids: { readonly threadId: string; readonly runId: string },
  input: ClientInput = {},
): Promise<ClientRun> {
  const { text = 'Hello', signal } = input
  const agent = new HttpAgent({
    url: RUN_URL,
    threadId: ids.threadId,
    fetch: (url, init) => handler(new Request(url, signal ? { ...init, signal } : init)),
  })
  agent.messages.push(...(input.messages ?? [{ id: 'user-1', role: 'user', content: text }]))
  if (input.state !== undefined) agent.state = input.state
  const events: BaseEvent[] = []
  const failures: Error[] = []
  const done = await agent.runAgent(
    {
      runId: ids.runId,
      ...(input.tools ? { tools: [...input.tools] } : {}),
      ...(input.context ? { context: [...input.context] } : {}),
      ...(input.resume ? { resume: [...input.resume] } : {}),
    },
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

/**
 * Runs the official client against `handler` and also returns what the handler received and
 * sent: each request, and the frames of the body the client read, cloned before it read them, so
 * that a check sees the very frames the client consumed.
 */
export async function runRecorded(
  handler: Handler,
  ids: { readonly threadId: string; readonly runId: string },
  input: ClientInput = {},
) {
  const requests: Request[] = []
  const bodies: Promise<string>[] = []
  const recording: Handler = async (request) => {
    requests.push(request)
    const response = await handler(request)
    bodies.push(response.clone().text())
    return response
  }
  const client = await runClient(recording, ids, input)
  const text = (await Promise.all(bodies)).join('')
  return { client, requests, text, frames: parseFrames(text) }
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
export function parseFrames(body: string): Frame[] {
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

/** One parsed and schema-checked frame. */
export type Frame = ReturnType<typeof EventSchemas.parse>

/** What a test saw, in order: parsed frames, and its own marks such as a hook's call. */
export type Log = (Frame | string)[]

/** Reads a response body frame by frame, parsing and schema-checking each one. */
export function frameReader(response: Response) {
  const reader = response.body?.getReader()
  if (reader === undefined) throw new Error('the response has no body')
  const decoder = new TextDecoder()
  const buffered: Frame[] = []
  let pending = ''
  return {
    /** The next frame, or `undefined` at the end of the body. */
    async next(): Promise<Frame | undefined> {
      while (buffered.length === 0) {
        const chunk = await reader.read()
        if (chunk.done) return undefined
        pending += decoder.decode(chunk.value, { stream: true })
        const parts = pending.split('\n\n')
        pending = parts.pop() ?? ''
        buffered.push(...parts.flatMap((part) => parseFrames(`${part}\n\n`)))
      }
      return buffered.shift()
    },
    cancel: () => reader.cancel(),
  }
}

/**
 * Pushes frames into `log` as they arrive, so that marks pushed by hooks interleave with them,
 * until the body ends or `until` holds for a frame.
 */
export async function readInto(
  frames: ReturnType<typeof frameReader>,
  log: Log,
  until: (frame: Frame) => boolean = () => false,
) {
  for (;;) {
    const frame = await frames.next()
    if (frame === undefined) return
    log.push(frame)
    if (until(frame)) return
  }
}

/** The frames of a log, without the marks. */
export function framesOf(log: Log): Frame[] {
  return log.flatMap((entry) => (typeof entry === 'string' ? [] : [entry]))
}

/** A promise and the function that resolves it. */
export function latch<T = void>() {
  let open: (value: T) => void = () => {}
  const opened = new Promise<T>((resolve) => {
    open = resolve
  })
  return { open, opened }
}

/** Lets pending promise reactions and macrotasks run. */
export async function settle(turns = 5) {
  for (let turn = 0; turn < turns; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}
