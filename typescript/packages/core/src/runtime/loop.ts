// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { StandardSchemaV1 } from '@standard-schema/spec'
import { partsProblem } from '../domain/content.ts'
import type { CallApproval, Decision } from '../domain/decision.ts'
import type { SerializableError } from '../domain/errors.ts'
import { LugosError, toSerializableError } from '../domain/errors.ts'
import type { AgentEvent } from '../domain/events.ts'
import type { JsonValue } from '../domain/json.ts'
import { isJsonValue } from '../domain/json.ts'
import type { ModelRequest, ModelStreamPart } from '../domain/model-call.ts'
import type { RunState } from '../domain/run-state.ts'
import { isToolContent, isToolElicitation, isToolError } from '../domain/tool-call.ts'
import type {
  Command,
  Consult,
  LoopInput,
  RunnableToolCall,
  Save,
  ToolOutcome,
} from '../domain/transition.ts'
import { mayHaveRun, transition } from '../domain/transition.ts'
import type { Usage } from '../domain/usage.ts'
import { usageDetails } from '../domain/usage.ts'
import type { Clock, IdGen } from '../ports/clock.ts'
import type { ConversationStore } from '../ports/conversation-store.ts'
import type { Authorize, AuthorizeRequest, Middleware, StepContext } from '../ports/middleware.ts'
import type { ModelPort } from '../ports/model.ts'
import type { SavePort } from '../ports/run-store.ts'
import type { Tool } from '../ports/tool.ts'

/** Validates a parsed structured answer. */
export type OutputCheck = (value: unknown) => Promise<StandardSchemaV1.Result<unknown>>

export type LoopSetup = {
  readonly model: ModelPort
  readonly tools: readonly Tool[]
  readonly maxParallelTools: number
  readonly middleware: readonly Middleware[]
  readonly authorize?: { readonly ask: Authorize; readonly timeoutMs: number }
  readonly context: unknown
  readonly clock: Clock
  readonly ids: IdGen
  readonly checkOutput?: OutputCheck
  readonly conversation?: { readonly store: ConversationStore; readonly last?: number }
  readonly durable?: SavePort
  readonly signal: AbortSignal
  readonly state: RunState
  readonly start: Extract<LoopInput, { type: 'start' }>
}

type Converse = Extract<Command, { type: 'load-conversation' | 'append-conversation' }>
type Prepare = Extract<Command, { type: 'prepare-model' }>
/** The outcomes of one command; the last one is returned, so the source is done when it is fed. */
type Source = AsyncGenerator<LoopInput, LoopInput | undefined>

const aborted: LoopInput = { type: 'aborted' }

/**
 * The shell: it executes the commands of `transition` and feeds their outcomes back as inputs,
 * until the state machine reaches a terminal event. It tells an abort from a failure by
 * `signal.aborted` alone, and does not run a command once the signal fired, nor once the run is
 * finished, but `emit` and the save in flight.
 */
export function runLoop(setup: LoopSetup): AsyncGenerator<AgentEvent> {
  let state = setup.state
  const tools = new Map(setup.tools.map((tool) => [tool.name, tool]))
  /** The tool calls waiting for a slot and those running, shared by every `run-tools` command. */
  const waiting: { readonly call: RunnableToolCall; readonly step: number }[] = []
  const running = new Set<RunnableToolCall>()
  let pumping = false

  /**
   * Feeds inputs to `transition` without recursion, so the stack does not grow with the steps. A work
   * stack holds the commands left and the sources still open; each outcome's commands run before
   * the next outcome is awaited. Once the run is finished, or when the consumer stops, the open
   * sources are closed.
   */
  async function* drive(first: LoopInput): AsyncGenerator<AgentEvent> {
    const work: (Command | Source)[] = []
    const feed = (input: LoopInput) => {
      const next = transition(state, input)
      state = next.state
      work.push(...next.commands.toReversed())
    }
    feed(first)
    try {
      for (let item = work.pop(); item !== undefined; item = work.pop()) {
        if ('next' in item) {
          if (state.status === 'finished') {
            await item.return(undefined)
            continue
          }
          const outcome = await item.next()
          if (outcome.done !== true) work.push(item)
          if (outcome.value !== undefined) feed(outcome.value)
        } else if (item.type === 'emit') yield item.event
        else if (item.type === 'save') feed(await saveAt(item.save))
        else if (state.status === 'finished') continue
        else if (setup.signal.aborted) feed(aborted)
        else if (item.type === 'run-tools') {
          // A begun call executes before new calls are checked.
          for (const call of item.calls) waiting[call.begun ? 'unshift' : 'push']({ call, ...item })
          if (!pumping) work.push(pump())
          pumping = true
        } else
          work.push(
            item.type === 'call-model'
              ? callModel(item.request)
              : item.type === 'consult'
                ? consult(item)
                : item.type === 'prepare-model'
                  ? prepare(item)
                  : item.type === 'check-output'
                    ? checkOutput(item.value)
                    : converse(item),
          )
      }
    } finally {
      for (const item of work) if ('next' in item) await item.return(undefined)
    }
  }

  /**
   * Runs a hook through the middleware in declaration order, up to the first non-`proceed`. A
   * hook that throws fails the run; on abort, the run stops waiting for the hook.
   */
  async function* consult(command: Consult): Source {
    const ctx = stepContext(command.step)
    let decision: Decision = { kind: 'proceed' }
    for (const middleware of setup.middleware) {
      const answer = await abortable(() => ask(middleware, command, ctx))
      if (answer.type !== 'value') return answer
      decision = answer.value ?? decision
      if (decision.kind !== 'proceed') break
    }
    const requestId = decision.kind === 'interrupt' && { requestId: setup.ids.next() }
    const effect = command.hook === 'beforeTool' && tools.get(command.call.name)?.effect
    return { type: 'decided', consult: command, decision, ...requestId, ...(effect && { effect }) }
  }

  /**
   * Runs the `prepareModel` pipeline in declaration order: each hook gets the previous one's
   * request. A hook that throws fails the run; on abort, the run stops waiting for the hook.
   */
  async function* prepare({ step, request }: Prepare): Source {
    const ctx = { ...stepContext(step), signal: setup.signal }
    let prepared = request
    for (const middleware of setup.middleware) {
      const answer = await abortable(() => middleware.prepareModel?.(ctx, prepared))
      if (answer.type !== 'value') return answer
      prepared = answer.value ?? prepared
    }
    return { type: 'prepared', request: prepared }
  }

  function stepContext(step: number): StepContext {
    const { runId, messages, usage } = state
    return { runId, step, messages, usage, context: setup.context }
  }

  /** Settles with the value `work` gives, or with `aborted`, or with `failed` when it throws. */
  async function abortable<T>(
    work: () => T | Promise<T>,
  ): Promise<{ readonly type: 'value'; readonly value: Awaited<T> } | LoopInput> {
    const abort = abortion(setup.signal)
    try {
      const done = (async () => ({ type: 'value' as const, value: await work() }))()
      const settled = await Promise.race([abort.fired.then(() => aborted), done])
      return setup.signal.aborted ? aborted : settled
    } catch (error) {
      return setup.signal.aborted ? aborted : { type: 'failed', error: toSerializableError(error) }
    } finally {
      abort.stop()
    }
  }

  /**
   * Streams one model call. On abort it stops waiting for the next part, so a model that ignores
   * its signal cannot hold the run; the stream is closed without waiting for it.
   */
  async function* callModel(request: Omit<ModelRequest, 'signal'>): Source {
    const messageId = setup.ids.next()
    const abort = abortion(setup.signal)
    let parts: AsyncIterator<ModelStreamPart> | undefined
    let open = true
    try {
      // Inside the try: a port that throws before returning its stream fails the model call.
      parts = setup.model.stream({ ...request, signal: setup.signal })[Symbol.asyncIterator]()
      while (true) {
        const next = await Promise.race([abort.fired, parts.next()])
        if (next === null || setup.signal.aborted) break
        if (next.done === true) {
          open = false
          break
        }
        yield { type: 'model-part', messageId, part: next.value }
      }
    } catch (error) {
      open = false
      if (!setup.signal.aborted) {
        // An adapter says that the request was never sent with `requestSent: false`.
        const requestSent = Reflect.get(Object(error), 'requestSent') !== false
        return { type: 'failed', error: toSerializableError(error), requestSent }
      }
    } finally {
      abort.stop()
      if (open) parts?.return?.().catch(() => {})
    }
    return { type: setup.signal.aborted ? 'model-aborted' : 'model-ended' }
  }

  /** Validates a structured answer; a validator that throws fails the run, an abort stops it. */
  async function* checkOutput(value: JsonValue): Source {
    const answer = await abortable(async () => setup.checkOutput?.(value))
    if (answer.type !== 'value') return answer
    const checked = answer.value ?? { value }
    const issues = checked.issues?.map((issue) => issue.message) ?? []
    const valid = checked.issues ? value : checked.value
    return { type: 'output-checked', value: valid, parsed: value, issues }
  }

  /** Executes a save point: at once without a port; a port that rejects or throws fails the run. */
  async function saveAt(save: Save): Promise<LoopInput> {
    if (setup.durable === undefined) return { type: 'saved' }
    try {
      const { kind } = await setup.durable.save(save)
      return { type: kind === 'ok' ? 'saved' : 'lease-lost' }
    } catch (error) {
      return { type: 'store-failed', message: toSerializableError(error).message }
    }
  }

  /**
   * Loads or appends a conversation; a store that rejects fails the run with
   * `conversation_failed`. An append that started is awaited whatever the signal does.
   */
  async function* converse(command: Converse): Source {
    const { store, last = 10 } = setup.conversation ?? {}
    if (command.type === 'append-conversation') {
      const { id, exchange, output } = command
      const failed = await store?.append(id, exchange).then(() => undefined, toSerializableError)
      return failed ? storeFailed(failed) : { type: 'appended', output, parsed: exchange.output }
    }
    const loaded = await abortable(async () => (await store?.load(command.id, { last })) ?? [])
    if (loaded.type === 'failed') return storeFailed(loaded.error)
    return loaded.type === 'value' ? { type: 'loaded', exchanges: loaded.value } : loaded
  }

  /**
   * Runs at most `maxParallelTools` tool calls at a time, those of every `run-tools` command, and
   * yields their outcomes in the order they settle, even when several settle while the run is
   * busy, so the core reads them in the order they drew their request ids (ADR 0020 §2). On abort
   * it stops waiting, so a tool that ignores its signal cannot hold the run; late results are
   * lost, as are those of a finished run.
   */
  async function* pump(): Source {
    const abort = abortion(setup.signal)
    const settled: (readonly [RunnableToolCall, LoopInput])[] = []
    let wake = () => {}
    try {
      for (;;) {
        for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
          const { call, step } = next
          running.add(call)
          void runTool(call, step).then((input) => {
            settled.push([call, input])
            wake()
          })
          if (running.size >= setup.maxParallelTools) break
        }
        let first = settled.shift()
        while (first === undefined) {
          const woken = new Promise<true>((resolve) => {
            wake = () => resolve(true)
          })
          if ((await Promise.race([abort.fired, woken])) === null) return aborted
          first = settled.shift()
        }
        if (setup.signal.aborted) return aborted
        const [call, input] = first
        running.delete(call)
        if (running.size === 0 && waiting.length === 0) return input
        yield input
      }
    } finally {
      abort.stop()
      pumping = false
    }
  }

  /**
   * Asks `authorize` whether an approved tool call may start: the reason it may not, or nothing.
   * A throw, the end of the time limit and an answer that is no decision hold the call.
   */
  async function notAllowed(
    request: AuthorizeRequest,
  ): Promise<Extract<ToolOutcome, { readonly type: 'refused' | 'held' }> | undefined> {
    if (setup.authorize === undefined) return undefined
    const { ask, timeoutMs } = setup.authorize
    const { context } = setup
    const limit = new AbortController()
    const signal = AbortSignal.any([setup.signal, limit.signal])
    const timer = setTimeout(() => limit.abort(), timeoutMs)
    const abort = abortion(signal)
    try {
      const answer = (async () => ask(request, { context, signal }))()
      const decision: Decision | null = await Promise.race([abort.fired, answer])
      if (decision?.kind === 'proceed') return undefined
      if (decision?.kind === 'deny') return { type: 'refused', reason: decision.reason }
      const none = signal.aborted ? `no answer within ${timeoutMs} ms` : 'no decision'
      return { type: 'held', reason: `authorize gave ${none}` }
    } catch (error) {
      return { type: 'held', reason: toSerializableError(error).message }
    } finally {
      clearTimeout(timer)
      abort.stop()
    }
  }

  async function runTool(call: RunnableToolCall, step: number): Promise<LoopInput> {
    const { index, begun } = call
    let usage: Partial<Usage> | undefined
    let open = true
    let early = true
    const tool = tools.get(call.name)
    const settled = (outcome: ToolOutcome, returned = false): LoopInput => {
      open = false
      const used = usage && { usage }
      return {
        type: 'tool-settled',
        index,
        outcome: { ...outcome, ...used },
        ...(begun && { begun }),
        ...(returned && { returned }),
        ...(early && { early }),
        // A missing tool cannot say whether it asked a form first, so its form says nothing.
        ...((!tool || tool.elicitation) && { asksFirst: true }),
      }
    }
    const reportUsage = (reported: Partial<Usage>) => {
      if (open) usage = summed(usage, reported)
    }
    try {
      if (tool === undefined) throw new LugosError('tool_unknown', `no tool named ${call.name}`)
      // A call that may have run is neither validated nor executed: `transition` decides.
      if (call.unknown) {
        const { effect, idempotent = false } = tool
        return settled({ type: 'unknown', requestId: setup.ids.next(), effect, idempotent })
      }
      let input = call.input
      if (tool.validate) {
        const checked = await tool.validate['~standard'].validate(input)
        if (checked.issues) {
          return settled({ type: 'invalid', issues: checked.issues.map((issue) => issue.message) })
        }
        input = checked.value
      }
      const { context, signal } = setup
      const { callId, key: idempotencyKey, answer, carry } = call
      const parties = setup.durable?.parties
      // `authorize` and the tool each get a copy: neither can change the other's, nor the run's.
      const approved = (): CallApproval | undefined =>
        call.approval && structuredClone({ ...call.approval, ...(parties && { parties }) })
      const approval = approved()
      const asked = {
        ...(approval && { approval }),
        ...(answer !== undefined && { answer }),
        ...(carry !== undefined && { carry }),
      }
      const ctx = { context, signal, step, callId, idempotencyKey, ...asked }
      const asks =
        approval === undefined &&
        begun === undefined &&
        (tool.elicitation !== undefined ||
          (typeof tool.needsApproval === 'function'
            ? await tool.needsApproval(input, ctx)
            : tool.needsApproval === true))
      if (asks) {
        const elicitation = tool.elicitation?.(input)
        const asking = { requestId: setup.ids.next(), effect: tool.effect }
        return settled({ type: 'approval', ...asking, ...(elicitation && { elicitation }) })
      }
      if (approval && begun === undefined) {
        const { name, effect } = tool
        const { runId } = state
        const start = { runId, callId, name, input, effect, idempotencyKey, approval }
        const refused = await notAllowed(start)
        if (refused) return settled(refused)
        // The call may have waited behind another one, or for `authorize`.
        const { validUntil = Number.POSITIVE_INFINITY } = call.approval?.authorization ?? {}
        if (setup.clock.now() >= validUntil)
          return settled({ type: 'held', reason: `the authorization of ${name} has lapsed` })
      }
      // A durable run saves the begin of a `write` or `external` call before it executes, and that
      // of a call that may have run before its tool became `read`.
      const effects = tool.effect !== 'read' || mayHaveRun(state, { index, asksFirst: true })
      if (setup.durable && effects && begun === undefined) {
        return { type: 'tool-checked', call }
      }
      early = false
      const value: unknown = await tool.execute(input, { ...ctx, reportUsage })
      // A returned ask interrupts like a static elicitation; `afterTool` never sees it.
      if (isToolElicitation(value)) {
        const { elicitation, carry } = value
        if (!isJsonValue({ elicitation, carry: carry ?? null }))
          throw new TypeError('the tool asked with a form or a carry JSON cannot carry')
        const asking = { requestId: setup.ids.next(), effect: tool.effect, elicitation }
        const form = { ...asking, ...(carry !== undefined && { carry }) }
        return settled({ type: 'approval', ...form }, true)
      }
      if (isToolContent(value)) {
        const problem = partsProblem(value.content, 'tool content')
        if (problem !== undefined) throw new TypeError(problem)
        const { content, output } = value
        return settled({ type: 'attached', value: toJson(output), content })
      }
      if (isToolError(value))
        return settled({ type: 'coded', code: value.code, message: value.message })
      return settled({ type: 'returned', value: toJson(value) })
    } catch (error) {
      return settled({ type: 'threw', error: toSerializableError(error) })
    }
  }

  return drive(setup.signal.aborted ? { ...setup.start, aborted: true } : setup.start)
}

/** A conversation store's failure, as the run's error. */
function storeFailed({ message }: SerializableError): LoopInput {
  return { type: 'failed', error: { name: 'LugosError', message, code: 'conversation_failed' } }
}

/** Resolves `fired` with `null` when the signal fires; `stop` removes the listener. */
function abortion(signal: AbortSignal): { fired: Promise<null>; stop: () => void } {
  let stop = () => {}
  const fired = new Promise<null>((resolve) => {
    const listener = () => resolve(null)
    if (signal.aborted) resolve(null)
    signal.addEventListener('abort', listener)
    stop = () => signal.removeEventListener('abort', listener)
  })
  return { fired, stop }
}

/**
 * Sums two usage reports; a sum with a count that is not a non-negative integer is -1, invalid.
 * The sum is estimated when either report is.
 */
function summed(a: Partial<Usage> = {}, b: Partial<Usage>): Partial<Usage> {
  const sum: { -readonly [K in keyof Usage]?: Usage[K] } = { ...a }
  if (b.estimated === true) sum.estimated = true
  for (const key of ['inputTokens', 'outputTokens', ...usageDetails] as const) {
    const [x = 0, y] = [a[key], b[key]]
    if (y !== undefined)
      sum[key] = [x, y].every((n) => Number.isSafeInteger(n) && n >= 0) ? x + y : -1
  }
  return sum
}

/** A tool's return value as JSON data; `undefined` becomes `null`. */
function toJson(value: unknown): JsonValue {
  const json: unknown = JSON.parse(JSON.stringify(value ?? null))
  if (isJsonValue(json)) return json
  throw new TypeError('the tool returned a value JSON cannot carry')
}

function ask(middleware: Middleware, command: Consult, ctx: StepContext) {
  switch (command.hook) {
    case 'beforeModel':
      return middleware.beforeModel?.(ctx)
    case 'afterModel':
      return middleware.afterModel?.(ctx, command.reply)
    case 'beforeTool':
      return middleware.beforeTool?.(ctx, command.call)
    case 'afterTool':
      return middleware.afterTool?.(ctx, command.call, command.result)
  }
}
