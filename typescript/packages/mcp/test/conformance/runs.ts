// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The lugos side of the ported scenarios: an agent whose scripted model calls the tools that
// `connectMcp` listed, with a fixed clock and ids (typescript/AGENTS.md, Tests).
import type { JsonValue, ModelStreamPart, Tool } from '@lugos/core'
import { defineAgent } from '@lugos/core'
import { type FakeModel, fakeModel, fixedClock, sequentialIds } from '@lugos/testing'

/** One tool call the model makes: the tool's name and its arguments. */
export type ScriptedCall = {
  readonly name: string
  readonly arguments: Readonly<Record<string, JsonValue>>
}

/** A model reply that calls `calls`, in order, with ids `call-1`, `call-2`, and so on. */
export const callTurn = (calls: readonly ScriptedCall[]): readonly ModelStreamPart[] => [
  ...calls.map(
    (call, index): ModelStreamPart => ({
      type: 'tool-call',
      callId: `call-${index + 1}`,
      name: call.name,
      input: JSON.stringify(call.arguments),
    }),
  ),
  { type: 'finish', finishReason: { unified: 'tool-calls' } },
]

/** A model reply that ends the run with `text`. */
export const textTurn = (text: string): readonly ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  { type: 'finish', finishReason: { unified: 'stop' } },
]

/** Runs an agent over `tools` whose model follows `script`; returns the model and the result. */
export async function runAgent(
  tools: readonly Tool[],
  script: readonly (readonly ModelStreamPart[])[],
) {
  const model: FakeModel = fakeModel(script)
  const agent = defineAgent({
    name: 'assistant',
    model,
    tools,
    budget: { maxSteps: 4 },
    clock: fixedClock(0),
    ids: sequentialIds('cf-'),
  })
  const result = await agent.run('Use the tools.').result
  return { model, result }
}
