// SPDX-License-Identifier: CECILL-C
import { toSerializableError } from '../domain/errors.ts'
import type { AgentEvent } from '../domain/events.ts'
import type { ModelRequest } from '../domain/model-call.ts'
import type { RunState } from '../domain/run-state.ts'
import type { LoopInput } from '../domain/transition.ts'
import { transition } from '../domain/transition.ts'
import type { IdGen } from '../ports/clock.ts'
import type { ModelPort } from '../ports/model.ts'

export type LoopSetup = {
  readonly model: ModelPort
  readonly ids: IdGen
  readonly signal: AbortSignal
  readonly state: RunState
  readonly start: LoopInput
}

/**
 * The shell: it executes the commands of `transition` and feeds their outcomes back as inputs,
 * until the state machine reaches a terminal event.
 */
export function runLoop(setup: LoopSetup): AsyncGenerator<AgentEvent> {
  let state = setup.state

  async function* feed(input: LoopInput): AsyncGenerator<AgentEvent> {
    const next = transition(state, input)
    state = next.state
    for (const command of next.commands) {
      if (command.type === 'emit') yield command.event
      else for await (const outcome of callModel(command.request)) yield* feed(outcome)
    }
  }

  async function* callModel(request: Omit<ModelRequest, 'signal'>): AsyncGenerator<LoopInput> {
    const messageId = setup.ids.next()
    try {
      for await (const part of setup.model.stream({ ...request, signal: setup.signal })) {
        yield { type: 'model-part', messageId, part }
        if (state.status === 'finished') return
      }
    } catch (error) {
      yield { type: 'model-failed', error: toSerializableError(error) }
      return
    }
    yield { type: 'model-ended' }
  }

  return feed(setup.start)
}
