// SPDX-License-Identifier: CECILL-C
import type { SerializableError } from './errors.ts'
import { toSerializableError } from './errors.ts'
import type { AgentEvent } from './events.ts'
import type { AssistantMessage } from './messages.ts'
import type { ModelRequest, ModelStreamPart } from './model-call.ts'
import type { RunState } from './run-state.ts'
import type { Usage } from './usage.ts'
import { addUsage } from './usage.ts'

/** A fact fed to `transition`: something that happened. Ids and times arrive here as values. */
export type LoopInput =
  | { readonly type: 'start'; readonly runId: string; readonly at: number }
  | { readonly type: 'model-part'; readonly messageId: string; readonly part: ModelStreamPart }
  | { readonly type: 'model-ended' }
  | { readonly type: 'model-failed'; readonly error: SerializableError }

/** A request from `transition` to the shell. */
export type Command =
  | { readonly type: 'emit'; readonly event: AgentEvent }
  | { readonly type: 'call-model'; readonly request: Omit<ModelRequest, 'signal'> }

export type Transition = { readonly state: RunState; readonly commands: readonly Command[] }

const emit = (event: AgentEvent): Command => ({ type: 'emit', event })

/** The pure agent loop: every decision on run state and event order is taken here. */
export function transition(state: RunState, input: LoopInput): Transition {
  if (state.status === 'finished') return { state, commands: [] }
  switch (input.type) {
    case 'start':
      return start(state, input.runId, input.at)
    case 'model-part':
      return receivePart(state, input.messageId, input.part)
    case 'model-ended':
      return endModelCall(state)
    case 'model-failed':
      return fail(state, input.error)
  }
}

function start(state: RunState, runId: string, at: number): Transition {
  const next: RunState = { ...state, status: 'model', runId, startedAt: at, step: 1 }
  return {
    state: next,
    commands: [
      emit({ type: 'run.started', runId, agent: state.agent }),
      emit({ type: 'step.started', step: next.step }),
      {
        type: 'call-model',
        request: {
          messages: next.messages,
          tools: [],
          toolChoice: 'auto',
          responseFormat: { type: 'text' },
        },
      },
    ],
  }
}

function receivePart(state: RunState, messageId: string, part: ModelStreamPart): Transition {
  const reply = state.reply
  switch (part.type) {
    case 'text-delta':
      return {
        state: { ...state, reply: { ...reply, text: reply.text + part.delta } },
        commands: [emit({ type: 'text.delta', messageId, delta: part.delta })],
      }
    case 'tool-call': {
      const call = { callId: part.callId, name: part.name, input: part.input }
      return {
        state: { ...state, reply: { ...reply, toolCalls: [...reply.toolCalls, call] } },
        commands: [],
      }
    }
    case 'finish':
      return {
        state: { ...state, reply: part.usage ? { ...reply, usage: part.usage } : reply },
        commands: [],
      }
    case 'error':
      return fail(state, toSerializableError(part.error))
  }
}

function endModelCall(state: RunState): Transition {
  const { text, toolCalls, usage: reported } = state.reply
  const usage: Usage =
    reported?.inputTokens !== undefined && reported.outputTokens !== undefined
      ? { inputTokens: reported.inputTokens, outputTokens: reported.outputTokens }
      : {
          inputTokens: reported?.inputTokens ?? 0,
          outputTokens: reported?.outputTokens ?? 0,
          estimated: true,
        }
  const reply: AssistantMessage = {
    role: 'assistant',
    content: [
      ...(text === '' ? [] : [{ type: 'text' as const, text }]),
      ...toolCalls.map((call) => ({ type: 'tool-call' as const, ...call })),
    ],
  }
  const next: RunState = {
    ...state,
    status: 'finished',
    messages: [...state.messages, reply],
    usage: addUsage(state.usage, usage),
    reply: { text: '', toolCalls: [] },
  }
  return {
    state: next,
    commands: [
      emit({ type: 'usage', usage }),
      emit({ type: 'run.finished', stopReason: 'end', output: text }),
    ],
  }
}

function fail(state: RunState, error: SerializableError): Transition {
  return {
    state: { ...state, status: 'finished' },
    commands: [emit({ type: 'run.error', error })],
  }
}
