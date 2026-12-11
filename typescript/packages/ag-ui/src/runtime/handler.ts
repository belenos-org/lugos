// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The framework-agnostic AG-UI handler (ADR 0006, section 4): refusals before the run are HTTP
// statuses with no stream; once the run starts, everything is an event, and failures are
// `RUN_ERROR`.
import type { AGUIEvent } from '@ag-ui/core'
import type { AgentEvent, RunOptions } from '@lugos/core'
import { sseFrame } from '../domain/framing.ts'
import { readRunInput } from '../domain/input.ts'
import {
  activityEvent,
  initialMapping,
  mapEvent,
  pendingEvents,
  type RecordedInterrupts,
} from '../domain/mapping.ts'
import type {
  AguiHandlerOptions,
  AguiRequestContext,
  AguiResume,
  AguiUnrecorded,
  InterruptEvent,
} from './options.ts'

const SSE_HEADERS = { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }

/** A refusal before the run: a status and a fixed text, never an event stream. */
function refusal(status: number, text: string): Response {
  return new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } })
}

/** An interrupt that no hook recorded cannot be resumed, so it must not look resumable. */
const NOT_RECORDED: AgentEvent = {
  type: 'run.error',
  error: { name: 'LugosError', message: 'interrupt_not_recorded', code: 'interrupt_not_recorded' },
}

/** A failure of the run's own stream, which the core never produces on purpose. */
const BROKEN: AgentEvent = { type: 'run.error', error: { name: 'Error', message: 'broken' } }

/** The recorded interrupts, or `undefined` when there is no hook or it fails. */
async function record<Context>(
  options: AguiHandlerOptions<Context>,
  events: readonly InterruptEvent[],
  ctx: AguiRequestContext,
): Promise<RecordedInterrupts | undefined> {
  try {
    return await options.interrupts?.(events, ctx)
  } catch {
    return undefined
  }
}

/**
 * Maps the run's events and writes their frames until the terminal one. The run is consumed to
 * its end even when nobody reads any more: `write` then drops the frames. Interrupts are
 * announced, with their activities, only once the `interrupts` hook recorded them.
 */
async function pump<Context>(
  run: AsyncIterable<AgentEvent>,
  ctx: AguiRequestContext,
  options: AguiHandlerOptions<Context>,
  write: (frames: readonly AGUIEvent[]) => void,
) {
  let state = initialMapping(ctx.body.threadId, ctx.body.runId)
  const interrupts: InterruptEvent[] = []
  const held: AGUIEvent[] = []
  const emit = (event: AgentEvent, recorded?: RecordedInterrupts, last: AGUIEvent[] = []) => {
    const mapped = mapEvent(state, event, recorded)
    state = mapped.state
    // An activity follows its event's frames, except a terminal frame, which stays last.
    const cut = state.ended ? -1 : mapped.events.length
    write([...mapped.events.slice(0, cut), ...last, ...mapped.events.slice(cut)])
  }
  try {
    for await (const event of run) {
      const activity = options.activities?.(event)
      const own = activity === undefined ? [] : [activityEvent(activity)]
      if (event.type === 'interrupt') {
        interrupts.push(event)
        held.push(...own)
        emit(event)
      } else if (event.type === 'run.finished' && event.stopReason === 'interrupted') {
        const recorded = await record(options, interrupts, ctx)
        if (recorded === undefined) emit(NOT_RECORDED)
        else emit(event, recorded, [...held, ...own])
      } else {
        emit(event, undefined, own)
      }
      if (state.ended) return
    }
  } catch {
    emit(BROKEN)
  }
}

/**
 * The run's events as SSE frames. Cancelling the body calls `cancel`; frames written after it
 * are dropped while the run goes on to its end.
 */
function eventStream<Context>(
  run: AsyncIterable<AgentEvent>,
  ctx: AguiRequestContext,
  options: AguiHandlerOptions<Context>,
  cancel: () => void,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  let open = true
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (frames: readonly AGUIEvent[]) => {
        for (const frame of open ? frames : []) controller.enqueue(encoder.encode(sseFrame(frame)))
      }
      void pump(run, ctx, options, write).then(() => {
        if (open) controller.close()
      })
    },
    cancel() {
      open = false
      cancel()
    },
  })
}

/** What a hook gives the run besides its input. */
function extras<Context>(given: Pick<RunOptions<Context>, 'context' | 'model' | 'durable'>) {
  const { context, model, durable } = given
  return {
    ...(context === undefined ? {} : { context }),
    ...(model === undefined ? {} : { model }),
    ...(durable === undefined ? {} : { durable }),
  }
}

/** Unrecorded interrupt events, replayed as the run that raised them ends: nothing runs. */
async function* replayed(
  agent: string,
  { unrecorded, runId }: AguiUnrecorded,
): AsyncGenerator<AgentEvent> {
  yield { type: 'run.started', runId, agent }
  yield* unrecorded
  yield { type: 'run.finished', stopReason: 'interrupted' }
}

/** Gives up the claim on a stored run; a failure leaves it claimed, and the 500 still goes. */
async function release(resumed: Pick<AguiResume, 'release'>) {
  try {
    await resumed.release?.()
  } catch {}
}

/**
 * Whether a resume approves a tool call, which then runs before the run's first event. An
 * approved answer counts unless it answers a request with no tool call.
 */
function approvesTool({ resume, approvals }: AguiResume<unknown>): boolean {
  return Object.entries(approvals).some(
    ([id, { answer }]) =>
      answer === 'approved' &&
      !resume.approvals.some((request) => request.requestId === id && request.call === undefined),
  )
}

/**
 * The resumed run's events, then a `release` once it ended with `run.error` right after
 * `run.started`, with only `usage` events between them, when no work can have happened: the
 * resume approves no tool call. A durable resume is no exception, since an approved tool may have
 * run with nothing saved after the claim (ADR 0020, section 4, as amended on 8 December 2026).
 */
async function* releasing(run: AsyncIterable<AgentEvent>, resumed: AguiResume<unknown>) {
  if (approvesTool(resumed)) return yield* run
  let seen: 'none' | 'started' | 'progressed' | 'refused' = 'none'
  try {
    for await (const event of run) {
      if (event.type === 'run.started' && seen === 'none') seen = 'started'
      else if (event.type === 'run.error' && seen === 'started') seen = 'refused'
      else if (event.type !== 'usage') seen = 'progressed'
      yield event
    }
  } finally {
    if (seen === 'refused') await release(resumed)
  }
}

/**
 * Whether the body is declared `application/json`. A browser sends any other type that a page may
 * set without a CORS preflight, so the check keeps another site from posting a run with the
 * user's cookies (ADR 0006, amendment 2026-12-12).
 */
const isJson = ({ headers }: Request) =>
  headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() === 'application/json'

/**
 * Serves `agent` over AG-UI: takes a `Request` whose body is a `RunAgentInput`, returns a
 * `Response`. A content type other than `application/json` gets 415, an invalid body gets 400, a
 * hook's `Response` is sent as is, a hook that throws gets 500 with a generic body; otherwise
 * the response streams the run's AG-UI events.
 * - A new run stops when the request's signal aborts or the reader cancels the body.
 * - A resumed run is detached: it runs to its end whatever the client does, since an approved
 *   tool must not be left half done once its run was claimed.
 * - Unrecorded interrupt events are recorded and streamed as the run that raised them ends.
 */
export function aguiHandler<Context = unknown>(
  options: AguiHandlerOptions<Context>,
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (!isJson(request)) return refusal(415, 'The content type must be application/json.')
    const body = readRunInput(await request.json().catch(() => undefined))
    if (body === undefined) return refusal(400, 'The body is not a valid RunAgentInput.')
    const resume = body.resume !== undefined && body.resume.length > 0 ? options.resume : null
    if (resume === undefined) return refusal(400, 'This endpoint does not resume runs.')
    const cancelled = new AbortController()
    const store = options.conversations
    let run: AsyncIterable<AgentEvent>
    try {
      if (resume === null) {
        const started = await options.start({ request, body, resuming: false })
        if (started instanceof Response) return started
        if (started.input === undefined) return refusal(400, 'The request gives no input to run.')
        const signal = AbortSignal.any([request.signal, cancelled.signal])
        const { conversationId: id } = started
        const conversation = store && id !== undefined ? { conversation: { store, id } } : {}
        run = options.agent.run(started.input, { signal, ...conversation, ...extras(started) })
      } else {
        const resumed = await resume({ request, body })
        if (resumed instanceof Response) return resumed
        if ('pending' in resumed) {
          const frames = pendingEvents(body, resumed.pending, resumed.runId)
          return new Response(frames.map(sseFrame).join(''), { headers: SSE_HEADERS })
        }
        if ('unrecorded' in resumed) {
          run = replayed(options.agent.name, resumed)
        } else {
          // A resume never gets a conversation id: it extends the one its stored run carries.
          const { resume: state, approvals } = resumed
          const conversation = store ? { conversation: { store } } : {}
          try {
            const resumedRun = options.agent.run(undefined, {
              resume: state,
              approvals,
              ...conversation,
              ...extras(resumed),
            })
            run = releasing(resumedRun, resumed)
          } catch (error) {
            await release(resumed)
            throw error
          }
        }
      }
    } catch {
      return refusal(500, 'The run could not start.')
    }
    const onCancel = resume === null ? () => cancelled.abort() : () => {}
    return new Response(eventStream(run, { request, body }, options, onCancel), {
      headers: SSE_HEADERS,
    })
  }
}
