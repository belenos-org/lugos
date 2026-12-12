// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// What an application that only imports the package does to its environment (FR-STO7): prints the
// variables that were read while it imported the package, built an agent without a store and ran it.
const read = new Set<string>()
/** Read by the module loader of Node itself, at each import. */
const byNode = 'WATCH_REPORT_DEPENDENCIES'
process.env = new Proxy(process.env, {
  get(target, name) {
    if (typeof name === 'string') read.add(name)
    return Reflect.get(target, name)
  },
  has(target, name) {
    read.add(String(name))
    return Reflect.has(target, name)
  },
  ownKeys(target) {
    read.add('*')
    return Reflect.ownKeys(target)
  },
})
const { defineAgent } = await import('@lugos/core')
const stores = await import('../../src/index.ts')
const agent = defineAgent({
  name: 'plain',
  instructions: 'Answer.',
  budget: { maxSteps: 2 },
  model: {
    id: 'scripted:model',
    async *stream() {
      yield { type: 'text-delta', delta: 'Done.' }
      yield { type: 'finish', finishReason: { unified: 'stop' } }
    },
  },
})
const events: string[] = []
for await (const { type } of agent.run('Hello')) events.push(type)

export {}

console.log(
  JSON.stringify({
    ended: events.at(-1),
    opens: typeof stores.openStores,
    read: [...read].filter((name) => name !== byNode),
  }),
)
