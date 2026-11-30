// SPDX-License-Identifier: CECILL-C
// The framework-agnostic AG-UI handler (ADR 0006, section 4): refusals before the run are HTTP
// statuses with no stream; once the run starts, everything is an event, and failures are
// `RUN_ERROR`.
import type { AgentEvent } from '@lugos/core'
import { sseFrame } from '../domain/framing.ts'
import { readRunInput } from '../domain/input.ts'
import { initialMapping, type MappingState, mapEvent } from '../domain/mapping.ts'
import type { AguiHandlerOptions } from './options.ts'

const SSE_HEADERS = { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }

/** A refusal before the run: a status and a fixed text, never an event stream. */
function refusal(status: number, text: string): Response {
  return new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } })
}

/** Until the run state is recorded by the `interrupts` hook, an interrupt cannot be resumed. */
const NOT_RECORDED: AgentEvent = {
  type: 'run.error',
  error: { name: 'LugosError', message: 'interrupt_not_recorded', code: 'interrupt_not_recorded' },
}

/** The run's events as SSE frames. Cancelling the body calls `cancel`. */
function eventStream(
  events: AsyncIterable<AgentEvent>,
  mapping: MappingState,
  cancel: () => void,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const iterator = events[Symbol.asyncIterator]()
  let state = mapping
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      // Pull until one frame is written: an event may map to none.
      for (;;) {
        const next = await iterator.next()
        if (next.done) return controller.close()
        const event = next.value
        const interrupted = event.type === 'run.finished' && event.stopReason === 'interrupted'
        const mapped = mapEvent(state, interrupted ? NOT_RECORDED : event)
        state = mapped.state
        for (const frame of mapped.events) controller.enqueue(encoder.encode(sseFrame(frame)))
        if (state.ended) return controller.close()
        if (mapped.events.length > 0) return
      }
    },
    cancel,
  })
}

/**
 * Serves `agent` over AG-UI: takes a `Request` whose body is a `RunAgentInput`, returns a
 * `Response`. An invalid body gets 400, a `start` hook's `Response` is sent as is, a hook that
 * throws gets 500 with a generic body; otherwise the response streams the run's AG-UI events.
 */
export function aguiHandler<Context = unknown>(
  options: AguiHandlerOptions<Context>,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const body = readRunInput(await request.json().catch(() => undefined))
    if (body === undefined) return refusal(400, 'The body is not a valid RunAgentInput.')
    if (body.resume !== undefined && body.resume.length > 0) {
      return refusal(400, 'This endpoint does not resume runs.')
    }
    const cancelled = new AbortController()
    let run: AsyncIterable<AgentEvent>
    try {
      const started = await options.start({ request, body, resuming: false })
      if (started instanceof Response) return started
      const { input, context, model } = started
      if (input === undefined) return refusal(400, 'The request gives no input to run.')
      run = options.agent.run(input, {
        signal: AbortSignal.any([request.signal, cancelled.signal]),
        ...(context === undefined ? {} : { context }),
        ...(model === undefined ? {} : { model }),
      })
    } catch {
      return refusal(500, 'The run could not start.')
    }
    const stream = eventStream(run, initialMapping(body.threadId, body.runId), () =>
      cancelled.abort(),
    )
    return new Response(stream, { headers: SSE_HEADERS })
  }
}
