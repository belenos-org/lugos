// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The AG-UI mapping (ADR 0006, section 3): a pure, synchronous fold over a run's events. Each
// lugos event is mapped when it arrives; nothing waits for the next one. No timestamps, no ids
// of its own, no I/O: the same events always give the same AG-UI events.
import type { AGUIEvent, Interrupt, RunFinishedOutcome } from '@ag-ui/core'
import { EventType, PROTOCOL_VERSION } from '@ag-ui/core'
import type {
  AgentEvent,
  ApprovalRequest,
  JsonSchema,
  SerializableError,
  StopReason,
} from '@lugos/core'
import { resultFromEvents } from '@lugos/core'

/** The `expiresAt` the application recorded for each request, by `requestId`. */
export type RecordedInterrupts = {
  readonly [requestId: string]: { readonly expiresAt?: string }
}

/**
 * The client's ids, which AG-UI events carry instead of the lugos run id, and the recorded
 * interrupts of an interrupted run.
 */
export type AguiEventsOptions = {
  readonly threadId: string
  readonly runId: string
  readonly interrupts?: RecordedInterrupts
}

type UsageEvent = Extract<AgentEvent, { readonly type: 'usage' }>

/** An `ACTIVITY_SNAPSHOT` to emit after an event's own AG-UI events. */
export type AguiActivity = {
  readonly messageId: string
  readonly activityType: string
  readonly content: { readonly [key: string]: unknown }
  readonly replace?: boolean
}

/** A request still waiting for an answer, with its recorded expiry. */
export type AguiPendingRequest = { readonly request: ApprovalRequest; readonly expiresAt?: string }

/** What the fold remembers between events. Plain data. */
export type MappingState = {
  readonly threadId: string
  readonly runId: string
  /** The open step and the open text message, if any. */
  readonly step?: number
  readonly message?: string
  /** The text message of the current reply: a discarded reply's, or a tool call's parent. */
  readonly reply?: string
  readonly usage: readonly UsageEvent[]
  readonly requests: readonly ApprovalRequest[]
  /** Set once a terminal event was mapped: nothing follows it. */
  readonly ended: boolean
}

export type Mapped = { readonly state: MappingState; readonly events: readonly AGUIEvent[] }

export function initialMapping(threadId: string, runId: string): MappingState {
  return { threadId, runId, usage: [], requests: [], ended: false }
}

/** Closes the open text message, then, when `step` is set, the open step. */
function close(state: MappingState, step: boolean): Mapped {
  const events: AGUIEvent[] = []
  const { message, step: open, ...rest } = state
  if (message !== undefined) events.push({ type: EventType.TEXT_MESSAGE_END, messageId: message })
  if (!step) return { state: open === undefined ? rest : { ...rest, step: open }, events }
  if (open !== undefined) events.push({ type: EventType.STEP_FINISHED, stepName: `step-${open}` })
  return { state: rest, events }
}

/** The run's summed usage, only when no term is estimated: AG-UI forbids an unknown count. */
function usageOf(state: MappingState) {
  const { inputTokens, outputTokens, estimated } = resultFromEvents(state.usage).usage
  return estimated === true ? {} : { usage: [{ inputTokens, outputTokens }] }
}

/**
 * What an elicitation's answer must be, the resume payload: MCP's `ElicitResult`, accepted with
 * `content` that `requestedSchema` describes, or declined or cancelled (ADR 0007, section 4).
 */
function responseSchemaOf(requestedSchema: JsonSchema): JsonSchema {
  return {
    oneOf: [
      {
        type: 'object',
        properties: { action: { const: 'accept' }, content: requestedSchema },
        required: ['action', 'content'],
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: { action: { enum: ['decline', 'cancel'] } },
        required: ['action'],
        additionalProperties: false,
      },
    ],
  }
}

function interruptOf(request: ApprovalRequest, recorded: RecordedInterrupts | undefined) {
  const { requestId, call, effect, elicitation, outcomeUnknown, held } = request
  const expiresAt = recorded?.[requestId]?.expiresAt
  const lugos = {
    ...(effect === undefined ? {} : { effect }),
    ...(elicitation === undefined ? {} : { requestedSchema: elicitation.requestedSchema }),
    ...(outcomeUnknown === undefined ? {} : { idempotencyKey: outcomeUnknown.key }),
    ...(held === undefined ? {} : { held }),
  }
  const kind = outcomeUnknown ? 'outcome_unknown' : call ? 'tool_approval' : 'approval'
  const interrupt: Interrupt = {
    id: requestId,
    reason: elicitation ? 'elicitation' : kind,
    message: elicitation?.message ?? request.reason,
    ...(call === undefined ? {} : { toolCallId: call.callId }),
    ...(elicitation && { responseSchema: responseSchemaOf(elicitation.requestedSchema) }),
    ...(expiresAt === undefined ? {} : { expiresAt }),
    ...(Object.keys(lugos).length === 0 ? {} : { metadata: { lugos } }),
  }
  return interrupt
}

function outcomeOf(
  state: MappingState,
  stopReason: StopReason,
  recorded: RecordedInterrupts | undefined,
): RunFinishedOutcome {
  if (stopReason === 'end') return { type: 'success' }
  if (stopReason !== 'interrupted') return { type: 'cancelled' }
  return {
    type: 'interrupt',
    interrupts: state.requests.map((request) => interruptOf(request, recorded)),
  }
}

/** The fixed message of a failed run: never the error's own, which may carry internals. */
function failureOf(error: SerializableError) {
  return error.code === undefined
    ? { message: 'The run failed.' }
    : { message: `The run failed (${error.code}).`, code: error.code }
}

function terminal(
  state: MappingState,
  event: Extract<AgentEvent, { readonly type: 'run.finished' | 'run.error' }>,
  recorded: RecordedInterrupts | undefined,
): AGUIEvent {
  if (event.type === 'run.error') {
    return { type: EventType.RUN_ERROR, ...failureOf(event.error), ...usageOf(state) }
  }
  return {
    type: EventType.RUN_FINISHED,
    threadId: state.threadId,
    runId: state.runId,
    outcome: outcomeOf(state, event.stopReason, recorded),
    ...(event.output === undefined || event.output === null ? {} : { result: event.output }),
    ...usageOf(state),
    metadata: { lugos: { stopReason: event.stopReason } },
  }
}

/** `RUN_STARTED` with the client's ids; the lugos run id, when known, only in its metadata. */
function started(state: MappingState, lugosRunId: string | undefined): AGUIEvent {
  return {
    type: EventType.RUN_STARTED,
    threadId: state.threadId,
    runId: state.runId,
    protocolVersion: PROTOCOL_VERSION,
    ...(lugosRunId === undefined ? {} : { metadata: { lugos: { runId: lugosRunId } } }),
  }
}

function textDelta(
  state: MappingState,
  event: Extract<AgentEvent, { readonly type: 'text.delta' }>,
): Mapped {
  const { messageId, delta } = event
  const content: AGUIEvent = { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta }
  if (state.message === messageId) return { state, events: [content] }
  const closed = close(state, false)
  return {
    state: { ...closed.state, message: messageId, reply: messageId },
    events: [
      ...closed.events,
      { type: EventType.TEXT_MESSAGE_START, messageId, role: 'assistant' },
      content,
    ],
  }
}

/** The AG-UI events of one event that leaves the open message closed. */
function others(state: MappingState, event: AgentEvent, recorded?: RecordedInterrupts): Mapped {
  switch (event.type) {
    case 'run.started':
      return { state, events: [started(state, event.runId)] }
    case 'step.started': {
      const { reply: _discarded, ...rest } = state
      return {
        state: { ...rest, step: event.step },
        events: [{ type: EventType.STEP_STARTED, stepName: `step-${event.step}` }],
      }
    }
    case 'usage':
      return {
        state: { ...state, usage: [...state.usage, event] },
        events: [
          {
            type: EventType.CUSTOM,
            name: 'lugos.usage',
            value: { usage: event.usage },
          },
        ],
      }
    case 'decision': {
      // A reply that `afterModel` guides or denies is discarded: its text was already streamed.
      const { kind } = event.decision
      const discards = event.hook === 'afterModel' && (kind === 'guide' || kind === 'deny')
      if (!discards || state.reply === undefined) return { state, events: [] }
      const { reply: messageId, ...rest } = state
      return {
        state: rest,
        events: [{ type: EventType.CUSTOM, name: 'lugos.discarded', value: { messageId } }],
      }
    }
    case 'tool.call': {
      const { callId: toolCallId, name: toolCallName, input: delta } = event.call
      const parent = state.reply === undefined ? {} : { parentMessageId: state.reply }
      return {
        state,
        events: [
          { type: EventType.TOOL_CALL_START, toolCallId, toolCallName, ...parent },
          { type: EventType.TOOL_CALL_ARGS, toolCallId, delta },
          { type: EventType.TOOL_CALL_END, toolCallId },
        ],
      }
    }
    case 'tool.result': {
      const { callId: toolCallId, output } = event.result
      return {
        state,
        events: [
          {
            type: EventType.TOOL_CALL_RESULT,
            messageId: `${toolCallId}-result`,
            toolCallId,
            content: JSON.stringify(output),
            role: 'tool',
          },
        ],
      }
    }
    case 'interrupt':
      return { state: { ...state, requests: [...state.requests, event.request] }, events: [] }
    case 'run.finished':
    case 'run.error':
      return { state: { ...state, ended: true }, events: [terminal(state, event, recorded)] }
    default:
      return { state, events: [] }
  }
}

/**
 * Maps one event. `recorded` gives the `expiresAt` of each request when an interrupted run
 * finishes. Before a terminal event, the open message and step are closed; after it, nothing.
 */
export function mapEvent(
  state: MappingState,
  event: AgentEvent,
  recorded?: RecordedInterrupts,
): Mapped {
  if (state.ended) return { state, events: [] }
  if (event.type === 'text.delta') return textDelta(state, event)
  const ends = event.type === 'run.finished' || event.type === 'run.error'
  const closed = close(state, ends || event.type === 'step.started')
  const mapped = others(closed.state, event, recorded)
  return { state: mapped.state, events: [...closed.events, ...mapped.events] }
}

/**
 * Maps a run's events to AG-UI events, with the client's `threadId` and `runId`. The lugos run
 * id travels only in `RUN_STARTED`'s `metadata.lugos.runId`. Run state, decision reasons and
 * feedback, instructions and error messages are never part of the result.
 */
export function aguiEvents(events: Iterable<AgentEvent>, options: AguiEventsOptions): AGUIEvent[] {
  let state = initialMapping(options.threadId, options.runId)
  const out: AGUIEvent[] = []
  for (const event of events) {
    const mapped = mapEvent(state, event, options.interrupts)
    state = mapped.state
    out.push(...mapped.events)
  }
  return out
}

/** The `ACTIVITY_SNAPSHOT` of an activity. */
export function activityEvent(activity: AguiActivity): AGUIEvent {
  const { messageId, activityType, content, replace } = activity
  return {
    type: EventType.ACTIVITY_SNAPSHOT,
    messageId,
    activityType,
    content,
    ...(replace === undefined ? {} : { replace }),
  }
}

/**
 * A run that does not run: `RUN_STARTED`, then `RUN_FINISHED` with an interrupt outcome listing
 * the requests still pending, as AG-UI allows when a resume does not answer them all.
 */
export function pendingEvents(
  ids: { readonly threadId: string; readonly runId: string },
  pending: readonly AguiPendingRequest[],
  lugosRunId?: string,
): AGUIEvent[] {
  const state = {
    ...initialMapping(ids.threadId, ids.runId),
    requests: pending.map((p) => p.request),
  }
  const recorded: RecordedInterrupts = Object.fromEntries(
    pending.map(({ request, expiresAt }) => [
      request.requestId,
      expiresAt === undefined ? {} : { expiresAt },
    ]),
  )
  return [
    started(state, lugosRunId),
    terminal(state, { type: 'run.finished', stopReason: 'interrupted' }, recorded),
  ]
}
