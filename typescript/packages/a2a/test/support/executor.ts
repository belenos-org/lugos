// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The test agent's executor (M7 specification, criteria preamble): it chooses its behaviour from
// the first word of the message that starts a task, as the TCK's server does by `messageId`
// prefix, and records what it saw. Ids and texts it writes are fixed; the task and context ids
// are the SDK server's, so tests compare them with what `seen` recorded, never by value.
import {
  Message,
  Task,
  TaskArtifactUpdateEvent,
  type TaskState,
  TaskStatusUpdateEvent,
} from '@a2a-js/sdk'
import {
  AgentEvent,
  type AgentExecutor,
  type ExecutionEventBus,
  type RequestContext,
} from '@a2a-js/sdk/server'
import { isRecord, type JsonObject, TIMESTAMP } from './server.ts'

/** The behaviours, named as the TCK's server names them. */
export const BEHAVIOURS = [
  'tck-complete-task',
  'tck-message-response',
  'tck-input-required',
  'tck-multi-turn',
  'tck-reject-task',
  'tck-fail-task',
  'tck-cancel-task',
  'tck-auth-required',
  'tck-wait',
  'tck-throw',
] as const
export type Behaviour = (typeof BEHAVIOURS)[number]

/** One message the executor received. */
export type Seen = {
  readonly text: string
  readonly messageId: string
  readonly taskId: string
  readonly contextId: string
  /** True when the message continued an existing task. */
  readonly followUp: boolean
  /** The tenant the server read from the request, if any. */
  readonly tenant: string | undefined
}

export type ExecutorOptions = {
  /** The parts of the `tck-input-required` question; one text part, `Which city?`, by default. */
  readonly question?: readonly JsonObject[]
}

/** The executor, what it saw, and a way to wait for a `tck-wait` message to arrive. */
export type TestExecutor = {
  readonly executor: AgentExecutor
  readonly seen: Seen[]
  /** Resolves when the next `tck-wait` message reaches the executor, which then never answers. */
  waiting(): Promise<void>
}

/** The text artifact of a completed `tck-complete-task`. */
export const COMPLETE_TEXT = 'It is sunny.'
/** The data artifact of a completed `tck-complete-task`. */
export const COMPLETE_DATA = { temperature: 21, unit: 'celsius' }
/** The status text of each failing behaviour. */
export const STATUS_TEXT = {
  'tck-reject-task': 'The test agent rejects this task.',
  'tck-fail-task': 'The test agent failed.',
  'tck-cancel-task': 'The test agent canceled this task.',
  'tck-auth-required': 'The test agent needs credentials.',
} as const
/** The questions of `tck-input-required` and `tck-multi-turn`, in order. */
export const QUESTIONS = ['Which city?', 'Which day?'] as const

const textOf = (message: Message): string => {
  const json = Message.toJSON(message)
  const parts = isRecord(json) && Array.isArray(json.parts) ? json.parts : []
  return parts
    .flatMap((part: unknown) =>
      isRecord(part) && typeof part.text === 'string' ? [part.text] : [],
    )
    .join('\n')
}

const behaviourOf = (text: string): Behaviour | undefined =>
  BEHAVIOURS.find((name) => text === name || text.startsWith(`${name} `))

/** The executor of the TCK behaviours. */
export function tckExecutor(options: ExecutorOptions = {}): TestExecutor {
  const seen: Seen[] = []
  const behaviours = new Map<string, Behaviour | undefined>()
  const answers = new Map<string, string[]>()
  const waiters: (() => void)[] = []
  let agentMessages = 0

  const agentMessage = (ctx: RequestContext, parts: readonly JsonObject[]): JsonObject => ({
    messageId: `agent-message-${++agentMessages}`,
    role: 'ROLE_AGENT',
    taskId: ctx.taskId,
    contextId: ctx.contextId,
    parts,
  })
  const status = (
    ctx: RequestContext,
    bus: ExecutionEventBus,
    state: keyof typeof TaskState,
    parts?: readonly JsonObject[],
  ) =>
    bus.publish(
      AgentEvent.statusUpdate(
        TaskStatusUpdateEvent.fromJSON({
          taskId: ctx.taskId,
          contextId: ctx.contextId,
          status: {
            state,
            timestamp: TIMESTAMP,
            ...(parts !== undefined && { message: agentMessage(ctx, parts) }),
          },
        }),
      ),
    )
  const artifact = (
    ctx: RequestContext,
    bus: ExecutionEventBus,
    artifactId: string,
    parts: readonly JsonObject[],
  ) =>
    bus.publish(
      AgentEvent.artifactUpdate(
        TaskArtifactUpdateEvent.fromJSON({
          taskId: ctx.taskId,
          contextId: ctx.contextId,
          artifact: { artifactId, parts },
          append: false,
          lastChunk: true,
        }),
      ),
    )
  const complete = (ctx: RequestContext, bus: ExecutionEventBus, text: string) => {
    artifact(ctx, bus, 'answer', [{ text }])
    status(ctx, bus, 'TASK_STATE_COMPLETED')
  }

  const executor: AgentExecutor = {
    async execute(ctx, bus) {
      const text = textOf(ctx.userMessage)
      const followUp = ctx.task !== undefined
      seen.push({
        text,
        messageId: ctx.userMessage.messageId,
        taskId: ctx.taskId,
        contextId: ctx.contextId,
        followUp,
        tenant: ctx.context.tenant,
      })
      if (!followUp) behaviours.set(ctx.taskId, behaviourOf(text))
      const behaviour = behaviours.get(ctx.taskId)
      const given = followUp ? [...(answers.get(ctx.taskId) ?? []), text] : []
      answers.set(ctx.taskId, given)

      if (behaviour === 'tck-message-response') {
        bus.publish(
          AgentEvent.message(
            Message.fromJSON({
              messageId: `agent-message-${++agentMessages}`,
              role: 'ROLE_AGENT',
              contextId: ctx.contextId,
              parts: [{ text: COMPLETE_TEXT }, { data: COMPLETE_DATA }],
            }),
          ),
        )
        bus.finished()
        return
      }
      bus.publish(
        AgentEvent.task(
          ctx.task ??
            Task.fromJSON({
              id: ctx.taskId,
              contextId: ctx.contextId,
              status: { state: 'TASK_STATE_SUBMITTED', timestamp: TIMESTAMP },
            }),
        ),
      )
      switch (behaviour) {
        case 'tck-complete-task':
          artifact(ctx, bus, 'answer', [{ text: COMPLETE_TEXT }])
          artifact(ctx, bus, 'measures', [{ data: COMPLETE_DATA }])
          status(ctx, bus, 'TASK_STATE_COMPLETED')
          break
        case 'tck-input-required':
          if (given.length === 0) {
            status(
              ctx,
              bus,
              'TASK_STATE_INPUT_REQUIRED',
              options.question ?? [{ text: QUESTIONS[0] }],
            )
          } else complete(ctx, bus, `It is sunny in ${given[0]}.`)
          break
        case 'tck-multi-turn': {
          const question = QUESTIONS[given.length]
          if (question !== undefined) {
            status(ctx, bus, 'TASK_STATE_INPUT_REQUIRED', [{ text: question }])
          } else complete(ctx, bus, `It is sunny in ${given[0]} on ${given[1]}.`)
          break
        }
        case 'tck-reject-task':
          status(ctx, bus, 'TASK_STATE_REJECTED', [{ text: STATUS_TEXT[behaviour] }])
          break
        case 'tck-fail-task':
          status(ctx, bus, 'TASK_STATE_FAILED', [{ text: STATUS_TEXT[behaviour] }])
          break
        case 'tck-cancel-task':
          status(ctx, bus, 'TASK_STATE_CANCELED', [{ text: STATUS_TEXT[behaviour] }])
          break
        case 'tck-auth-required':
          status(ctx, bus, 'TASK_STATE_AUTH_REQUIRED', [{ text: STATUS_TEXT[behaviour] }])
          break
        case 'tck-wait':
          for (const resolve of waiters.splice(0)) resolve()
          await new Promise<never>(() => {})
          break
        case 'tck-throw':
          throw new Error('the test agent threw')
        default:
          status(ctx, bus, 'TASK_STATE_FAILED', [{ text: `No test behaviour for: ${text}` }])
      }
      bus.finished()
    },
    async cancelTask() {},
  }
  const waiting = () => new Promise<void>((resolve) => waiters.push(resolve))
  return { executor, seen, waiting }
}
