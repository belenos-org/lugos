// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun|node scripts/test/pack/smoke.ts [scratch install]   (default node_modules/.cache/lugos-pack)
// The smoke program of FR-PK4 (ADR 0013, section 5), on the archives as installed, not on the
// sources: from each extracted archive's directory it imports every third-party package its
// manifest needs (@lugos/mcp loads its SDK lazily, so importing an entry point alone proves
// nothing), then imports every `exports` entry of every package, then runs one agent with one
// tool on a scripted model. Every resolved path must lie inside the scratch install (through its
// links), never under packages/. It exits 1 naming the package and the dependency at fault.
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { ModelPort, ModelStreamPart, Tool } from '@lugos/core'
import { repositoryLayout } from '../../lib/layout.ts'

const scratch = resolve(process.argv[2] ?? 'node_modules/.cache/lugos-pack')
const modules = join(scratch, 'node_modules')
const sources = join(repositoryLayout(process.cwd()).typescript, 'packages')
const runtime =
  process.versions.bun === undefined ? `node ${process.version}` : `bun ${process.versions.bun}`
const failures: string[] = []

type Probe = { resolve(specifier: string): string; load(specifier: string): Promise<unknown> }

/** A module written into `directory`, so that resolution starts there, as a dependent's would. */
async function probeIn(directory: string): Promise<Probe> {
  const file = join(directory, '.lugos-smoke-probe.mjs')
  writeFileSync(
    file,
    [
      '// SPDX-License-Identifier: CECILL-C',
      'export const resolve = (specifier) => import.meta.resolve(specifier)',
      'export const load = (specifier) => import(specifier)',
      '',
    ].join('\n'),
  )
  return import(pathToFileURL(file).href)
}

const inside = (path: string, directory: string): boolean => path.startsWith(directory + sep)

/** Resolves and imports `specifier` from `probe`; the real path must lie in `expected`. */
async function check(
  probe: Probe,
  owner: string,
  specifier: string,
  expected: string,
  what: string,
) {
  let path: string
  try {
    path = realpathSync(fileURLToPath(probe.resolve(specifier)))
  } catch (error) {
    failures.push(`${owner}: ${what} ${specifier} does not resolve: ${String(error)}`)
    return
  }
  if (inside(path, sources) || !inside(path, realpathSync(expected))) {
    failures.push(`${owner}: ${what} ${specifier} resolves to ${path}, outside the scratch install`)
    return
  }
  try {
    await probe.load(specifier)
  } catch (error) {
    failures.push(`${owner}: ${what} ${specifier} fails to import: ${String(error)}`)
  }
}

const readJson = (path: string): Record<string, unknown> => JSON.parse(readFileSync(path, 'utf8'))
const keys = (value: unknown): string[] =>
  typeof value === 'object' && value !== null ? Object.keys(value) : []

const names = readdirSync(join(modules, '@lugos'))
  .filter((name) => !name.startsWith('.'))
  .sort()
  .map((name) => `@lugos/${name}`)
let dependencies = 0
let entries = 0

for (const name of names) {
  const directory = join(modules, name)
  const manifest = readJson(join(directory, 'package.json'))
  const optional = manifest.peerDependenciesMeta ?? {}
  const needs = [
    ...keys(manifest.dependencies),
    ...keys(manifest.peerDependencies).filter((peer) => !keys(optional).includes(peer)),
  ].filter((dependency) => !dependency.startsWith('@lugos/'))
  const probe = await probeIn(directory)
  for (const dependency of needs) {
    const link = join(modules, dependency)
    if (!existsSync(link) && !isLink(link)) {
      failures.push(`${name}: dependency ${dependency} is not linked in the scratch install`)
      continue
    }
    dependencies++
    await check(probe, name, dependency, link, 'dependency')
  }
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink()
  } catch {
    return false
  }
}

const root = await probeIn(scratch)
for (const name of names) {
  const manifest = readJson(join(modules, name, 'package.json'))
  for (const entry of keys(manifest.exports)) {
    entries++
    await check(root, name, `${name}${entry.slice(1)}`, join(modules, name), 'entry point')
  }
}

if (failures.length === 0) {
  // Resolved from the scratch install's root, as checked above; imported by that URL.
  const core: typeof import('@lugos/core') = await import(root.resolve('@lugos/core'))
  const add: Tool<{ a: number; b: number }> = {
    name: 'add',
    description: 'Adds two numbers.',
    inputSchema: {
      type: 'object',
      properties: { a: { type: 'number' }, b: { type: 'number' } },
      required: ['a', 'b'],
    },
    effect: 'read',
    execute: ({ a, b }) => `sum=${a + b}`,
  }
  // Scripted: a tool call first, then a reply that repeats the tool's result from the request.
  const model: ModelPort = {
    id: 'smoke:scripted',
    async *stream(request): AsyncGenerator<ModelStreamPart> {
      const results = request.messages.flatMap((message) =>
        message.role === 'tool' ? message.content : [],
      )
      if (results.length === 0) {
        yield { type: 'tool-call', callId: 'call-1', name: 'add', input: '{"a":2,"b":3}' }
        yield {
          type: 'finish',
          finishReason: { unified: 'tool-calls' },
          usage: { inputTokens: 1, outputTokens: 1 },
        }
        return
      }
      yield { type: 'text-delta', delta: results.map((result) => String(result.output)).join(' ') }
      yield {
        type: 'finish',
        finishReason: { unified: 'stop' },
        usage: { inputTokens: 1, outputTokens: 1 },
      }
    },
  }
  const agent = core.defineAgent({ name: 'smoke', model, tools: [add], budget: { maxSteps: 3 } })
  const result = await agent.run('Add 2 and 3.').result
  if (result.stopReason !== 'end' || result.output !== 'sum=5') {
    failures.push(
      `@lugos/core: the run ended ${result.stopReason} with ${JSON.stringify(result.output)}`,
    )
  } else {
    console.log(`smoke: ${runtime}: run: end, output "${result.output}"`)
  }
}

for (const failure of failures) console.error(`smoke: ${failure}`)
console.log(
  `smoke: ${runtime}: ${names.length} packages, ${dependencies} third-party dependencies, ${entries} entry points, ${failures.length} failure(s)`,
)
process.exitCode = failures.length === 0 ? 0 : 1
