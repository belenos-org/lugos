// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { Budget } from './budget.ts'
import { MEDIA_TOKENS } from './budget.ts'
import type { ApprovalAnswer, ApprovalRequest, HookName } from './decision.ts'
import type { JsonValue } from './json.ts'
import type { Message, ProviderDataPart, RunInput } from './messages.ts'
import type { FinishReason, ResponseFormat, ToolChoice, ToolSpec } from './model-call.ts'
import { messageLength } from './model-call.ts'
import type { ToolCall, ToolResult } from './tool-call.ts'
import type { Command, JournalEntry } from './transition.ts'
import type { ReportedUsage, Usage } from './usage.ts'
import { zeroUsage } from './usage.ts'

/** One finished run of a conversation: its input, a text or parts, and its decided output. */
export type ConversationExchange = {
  readonly runId: string
  readonly input: RunInput
  readonly output: JsonValue
}

/** The versioned, JSON-safe projection of an interrupted run, from which it resumes. */
export type SerializedRunState = {
  readonly version: 1
  readonly runId: string
  readonly agent: string
  readonly messages: readonly Message[]
  readonly step: number
  readonly usage: Usage
  readonly pendingToolCalls: readonly ToolCall[]
  readonly toolResults: readonly ToolResult[]
  readonly approvals: readonly ApprovalRequest[]
  /** The end tool's value recorded before the interrupt, wrapped so that `null` is a value. */
  readonly endOutput?: { readonly value: JsonValue }
  /** The conversation the run belongs to, and its input, appended when it ends. */
  readonly conversation?: { readonly id: string; readonly input: RunInput }
  /** The save point a checkpoint was written at; an interrupt state has none (ADR 0008). */
  readonly saved?: { readonly point: CheckpointPoint }
}

/** An approved request of a resumed run, and what it allows its tool call. */
export type Grant = {
  readonly request: ApprovalRequest
  readonly answer: Extract<ApprovalAnswer, { readonly answer: 'approved' }>
  /** Whether the journal held a begin of the call when the request was answered. */
  readonly begun: boolean
}

/** The save points that write a checkpoint: a new run's first state, before a model call, a reply. */
export type CheckpointPoint = 'created' | 'model' | 'reply'

/** The model reply being streamed in the current step; `finishReason` comes with its `finish` part. */
export type Reply = {
  /** The id of the model call's parts, kept so that held text is emitted with it. */
  readonly messageId?: string
  /** Provider data in arrival order, first in the assistant message (ADR 0012). */
  readonly providerData?: readonly ProviderDataPart[]
  readonly text: string
  readonly toolCalls: readonly ToolCall[]
  readonly usage?: ReportedUsage
  readonly finishReason?: FinishReason
}

/** The state of the pure loop state machine. Plain data, so that a run can be serialized. */
export type RunState = {
  /** `deciding` waits for a model hook, or for the `beforeTool` decisions of a batch. */
  readonly status: 'ready' | 'deciding' | 'model' | 'tools' | 'finished'
  readonly runId: string
  readonly agent: string
  readonly startedAt: number
  readonly messages: readonly Message[]
  /** The sum of the `messageLength` of `messages`, kept so that a step's work stays constant. */
  readonly messageBytes: number
  readonly step: number
  readonly usage: Usage
  readonly reply: Reply
  readonly budget: Budget
  /** The usage charged for the current model call when the provider reports none. */
  readonly worstCase: Usage
  readonly tools: readonly ToolSpec[]
  /** `json` when the agent declares an `output` schema. */
  readonly format: ResponseFormat
  /** The hooks that at least one middleware implements. */
  readonly hooks: readonly HookName[]
  /** Whether a middleware implements `prepareModel`. */
  readonly prepares: boolean
  /** The tool names the step's prepared request offered; every tool when absent. Not serialized. */
  readonly offered?: readonly string[]
  readonly toolChoice: ToolChoice
  /** The end tool's name; with it, the run is in tool-only answer mode. */
  readonly endOn: string | undefined
  /** `live` emits text as it arrives, `held` once `afterModel` proceeds, `none` never. */
  readonly streamText: 'live' | 'held' | 'none'
  /** The end tool's last kept value in the batch, with its batch index (reply order wins). */
  readonly endOutput?: { readonly value: JsonValue; readonly index: number }
  /** The conversation the run belongs to, and its input, appended when it ends. */
  readonly conversation?: { readonly id: string; readonly input: RunInput }
  /** The current batch, in call order; a result stays `null` until its tool call settles. */
  readonly batch: readonly ToolCall[]
  readonly results: readonly (ToolResult | null)[]
  /** How many leading results of the batch were emitted as `tool.result`. */
  readonly emitted: number
  /** Batch indexes cleared by `beforeTool`, run once every decision of the batch is in. */
  readonly cleared: readonly number[]
  /** The approval requests the run waits for; it is interrupted once no tool call is open. */
  readonly requests: readonly ApprovalRequest[]
  /** The inputs approvers edited, by `callId`, for the current batch. */
  readonly edits: { readonly [callId: string]: JsonValue }
  /** The approvals of the resume, by batch index. Not serialized: a held call keeps its request. */
  readonly granted: { readonly [index: number]: Grant }
  /** The commands held until the save in flight is applied, in order. */
  readonly after: readonly Command[]
  /** The journal a durable run started with, by idempotency key. */
  readonly journal: readonly JournalEntry[]
}

export const emptyReply: Reply = { text: '', toolCalls: [] }

/** The state before `start`: the agent's name, the run's first messages, budget, tools. */
export function initialRunState(
  agent: string,
  messages: readonly Message[],
  setup: {
    readonly budget: Budget
    readonly tools: readonly ToolSpec[]
    readonly hooks?: readonly HookName[]
    readonly prepares?: boolean
    readonly format?: ResponseFormat
    readonly toolChoice?: ToolChoice
    readonly endOn?: string | undefined
    readonly streamText?: 'live' | 'held' | 'none'
  },
): RunState {
  return {
    status: 'ready',
    runId: '',
    agent,
    startedAt: 0,
    messages,
    messageBytes: messages.reduce(
      (sum, message) => sum + messageLength(message, setup.budget.mediaTokens ?? MEDIA_TOKENS),
      0,
    ),
    step: 0,
    usage: zeroUsage,
    reply: emptyReply,
    worstCase: zeroUsage,
    hooks: [],
    prepares: false,
    format: { type: 'text' },
    toolChoice: 'auto',
    endOn: undefined,
    streamText: 'live',
    ...setup,
    batch: [],
    results: [],
    emitted: 0,
    cleared: [],
    requests: [],
    edits: {},
    granted: {},
    after: [],
    journal: [],
  }
}

type Setup = Parameters<typeof initialRunState>[2]

/** The state a run resumes from: its projection without the agent's setup; `saved` marks a checkpoint. */
export function serializeRunState(state: RunState, point?: CheckpointPoint): SerializedRunState {
  const { runId, agent, messages, step, usage, requests } = state
  return {
    version: 1,
    runId,
    agent,
    messages,
    step,
    usage,
    pendingToolCalls: requests.flatMap((request) => (request.call ? [request.call] : [])),
    toolResults: state.results.flatMap((result) => (result ? [result] : [])),
    approvals: requests,
    ...(state.endOutput && { endOutput: { value: state.endOutput.value } }),
    ...(state.conversation && { conversation: state.conversation }),
    ...(point && { saved: { point } }),
  }
}

/**
 * Restores a serialized state under the agent's setup. A pending batch is the tool calls of the
 * last assistant message; the results before the first unsettled one were already emitted.
 */
export function restoreRunState(agent: string, saved: SerializedRunState, setup: Setup): RunState {
  const { runId, messages, step, usage, toolResults, approvals } = saved
  const last = messages.at(-1)
  const batch =
    saved.pendingToolCalls.length === 0 || last?.role !== 'assistant'
      ? []
      : last.content.flatMap((part) =>
          part.type === 'tool-call'
            ? [{ callId: part.callId, name: part.name, input: part.input }]
            : [],
        )
  const results = batch.map(
    (call) => toolResults.find((result) => result.callId === call.callId) ?? null,
  )
  const open = results.indexOf(null)
  // The recorded end value came from the last end tool call that settled with that value: a
  // later one with another value was guided. A resume settles no edited call before it.
  const value = JSON.stringify(saved.endOutput?.value)
  const index = batch.findLastIndex(
    (call, at) => call.name === setup.endOn && JSON.stringify(results[at]?.output) === value,
  )
  return {
    ...initialRunState(agent, messages, setup),
    runId,
    step,
    usage,
    batch,
    results,
    emitted: open < 0 ? results.length : open,
    requests: approvals,
    ...(saved.endOutput && { endOutput: { value: saved.endOutput.value, index } }),
    ...(saved.conversation && { conversation: saved.conversation }),
  }
}
