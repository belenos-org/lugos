// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Runner-agnostic contract suite for ModelPort adapters (ADR 0003, section 5; ADR 0002, section 1).
// Cases throw an Error naming the broken rule; they import no test runner.
import type { ModelPort, ModelRequest, ModelStreamPart } from '@lugos/core'

/** A fixed model call: the request to send, and a reply that satisfies every case. */
export type ModelPortScenario = {
  readonly name: 'text reply' | 'tool-call reply'
  /** The request without its signal: each case adds its own. */
  readonly request: Omit<ModelRequest, 'signal'>
  /** What a scripted port answers, for example `fakeModel([scenario.reply])`. */
  readonly reply: readonly ModelStreamPart[]
}

/** One contract case: register `run` under `name` with any test runner. It rejects on failure. */
export type ContractCase = { readonly name: string; run(): Promise<void> }

const system = { role: 'system', content: 'You are a terse assistant.' } as const

/** The fixed scenarios. A provider records its cassettes for exactly these requests. */
export const modelPortScenarios: readonly ModelPortScenario[] = [
  {
    name: 'text reply',
    request: {
      messages: [
        system,
        { role: 'user', content: [{ type: 'text', text: 'Reply with the single word: pong' }] },
      ],
      tools: [],
      toolChoice: 'auto',
      responseFormat: { type: 'text' },
      maxOutputTokens: 16,
      temperature: 0,
    },
    reply: [
      { type: 'text-delta', delta: 'pong' },
      { type: 'finish', finishReason: { unified: 'stop' }, usage: { outputTokens: 1 } },
    ],
  },
  {
    name: 'tool-call reply',
    request: {
      messages: [
        system,
        { role: 'user', content: [{ type: 'text', text: 'What is the weather in Paris?' }] },
      ],
      tools: [
        {
          name: 'get_weather',
          description: 'Returns the current weather in a city.',
          inputSchema: {
            type: 'object',
            properties: { city: { type: 'string' } },
            required: ['city'],
            additionalProperties: false,
          },
        },
      ],
      toolChoice: { type: 'tool', name: 'get_weather' },
      responseFormat: { type: 'text' },
      maxOutputTokens: 64,
      temperature: 0,
    },
    // A model that thinks before a tool call returns provider data first (ADR 0012).
    reply: [
      { type: 'provider-data', source: 'fake/fake', data: { thinking: 'Paris', signature: 's' } },
      { type: 'tool-call', callId: 'call-1', name: 'get_weather', input: '{"city": "Paris"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
  },
]

const isTerminal = (part: ModelStreamPart) => part.type === 'finish' || part.type === 'error'
const describeParts = (parts: readonly ModelStreamPart[]) => parts.map((p) => p.type).join(', ')

async function collect(port: ModelPort, scenario: ModelPortScenario): Promise<ModelStreamPart[]> {
  const parts: ModelStreamPart[] = []
  const signal = new AbortController().signal
  for await (const part of port.stream({ ...scenario.request, signal })) parts.push(part)
  return parts
}

function scenarioNamed(name: ModelPortScenario['name']): ModelPortScenario {
  const scenario = modelPortScenarios.find((s) => s.name === name)
  if (scenario === undefined) throw new Error(`modelPortContract: no scenario named ${name}`)
  return scenario
}

/**
 * The ModelPort contract cases. `makePort(scenario)` returns a fresh port that answers that
 * scenario's request: `fakeModel([scenario.reply])`, or a provider over cassettes recorded for
 * `scenario.request`. Each case calls it once.
 */
export function modelPortContract(
  makePort: (scenario: ModelPortScenario) => ModelPort,
): ContractCase[] {
  const ordering = modelPortScenarios.map(
    (scenario): ContractCase => ({
      name: `${scenario.name}: when the stream completes, its last part is its only finish or error part`,
      async run() {
        const parts = await collect(makePort(scenario), scenario)
        const last = parts.at(-1)
        if (parts.filter(isTerminal).length !== 1 || last === undefined || !isTerminal(last)) {
          throw new Error(
            `expected exactly one finish or error part, last; got [${describeParts(parts)}]`,
          )
        }
      },
    }),
  )
  const toolCall: ContractCase = {
    name: 'tool-call reply: yields a tool-call part whose input is a string, passed through unmodified',
    async run() {
      const scenario = scenarioNamed('tool-call reply')
      const parts = await collect(makePort(scenario), scenario)
      const calls = parts.filter((part) => part.type === 'tool-call')
      if (calls.length === 0) throw new Error(`no tool-call part in [${describeParts(parts)}]`)
      for (const call of calls) {
        if (typeof call.input !== 'string') {
          throw new Error(`tool-call ${call.callId}: input is ${typeof call.input}, not a string`)
        }
      }
    },
  }
  const abort: ContractCase = {
    name: 'abort: with a signal aborted by abort() before the model call, iteration rejects with that reason, unwrapped, before any text-delta or tool-call part',
    async run() {
      const scenario = scenarioNamed('text reply')
      const port = makePort(scenario)
      const controller = new AbortController()
      controller.abort()
      const parts: ModelStreamPart[] = []
      try {
        for await (const part of port.stream({ ...scenario.request, signal: controller.signal })) {
          parts.push(part)
        }
      } catch (error) {
        if (error !== controller.signal.reason) {
          throw new Error(`rejected with ${String(error)}, not the signal's reason`, {
            cause: error,
          })
        }
        const content = parts.filter((p) => p.type === 'text-delta' || p.type === 'tool-call')
        if (content.length > 0) {
          throw new Error(`yielded [${describeParts(content)}] before rejecting`)
        }
        return
      }
      throw new Error(`completed with [${describeParts(parts)}] instead of rejecting`)
    },
  }
  const id: ContractCase = {
    name: 'id: is a non-empty provider:model string',
    async run() {
      const port = makePort(scenarioNamed('text reply'))
      if (!/^[^\s:]+:\S+$/.test(port.id)) {
        throw new Error(`id ${JSON.stringify(port.id)} is not a provider:model string`)
      }
    },
  }
  return [...ordering, toolCall, abort, id]
}

export {
  approvalStoreLifecycleContract,
  conversationStoreLifecycleContract,
  opaqueFieldContract,
  runStoreLifecycleContract,
} from './lifecycle-contracts.ts'
export type {
  LifecycleShape,
  ListQueryShape,
  ManagedApprovalStoreShape,
  ManagedConversationStoreShape,
  ManagedRunStoreShape,
  PruneQueryShape,
  ScopeShape,
  SummaryShape,
} from './managed.ts'
export { promptSourceContract } from './prompt-contract.ts'
export type { PromptEntry, PromptSourceShape } from './prompts.ts'
export type {
  ChangeOutcomeShape,
  RecordIndexShape,
  RecordKeyShape,
  RecordPageOptionsShape,
  RecordPageShape,
  RecordQueryShape,
  RecordStorageShape,
  StoredRecordShape,
} from './record-storage.ts'
export { recordStorageContract } from './record-storage-contract.ts'
export { type RecordStorageRace, recordStorageRace } from './record-storage-race.ts'
export { type AgentWrapper, runHandleContract } from './run-handle-contract.ts'
export {
  approvalStoreContract,
  conversationStoreContract,
  listableVectorPortContract,
  runStoreContract,
  vectorPortContract,
} from './store-contracts.ts'
export type { ListableVectorPortShape } from './vectors.ts'
