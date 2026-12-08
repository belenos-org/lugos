// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The event fixtures of the cross-language suite (ADR 0018, section 4): the scenarios' runs
// under gates on both phases of each tool call, the classification of each fixture as `exact` or
// `per-step-multiset`, the data-driven runner, and the comparison an implementation's output
// must pass, with one renaming of the drawn ids over the whole fixture.
import { setImmediate } from 'node:timers'
import {
  type AgentConfig,
  type AgentEvent,
  type ApprovalAnswer,
  type Approvals,
  type Budget,
  type Clock,
  defineAgent,
  type Effect,
  type IdGen,
  type JsonValue,
  LugosError,
  type ModelPort,
  type ModelStreamPart,
  type RunHandle,
  type RunResult,
  type Tool,
  type ToolChoice,
  type ToolErrorCode,
  toolError,
} from '@lugos/core'
import { fixedClock, seededRandom, sequentialIds } from '@lugos/testing'
import { canonicalize } from './canonical.ts'
import { checkSchema } from './schema.ts'

/** The two phases of a tool call that the generator orders: its checks, then its execution. */
export type Phase = 'check' | 'execution'

/**
 * One run's order of each phase: the k-th call to reach a phase's gate takes rank `order[k]`, and
 * calls are released by rank. `together[phase][r - 1]` true releases rank r in the same tick as
 * rank r - 1, so that the calls settle together, in rank order (lugos-u48).
 */
export type Orders = {
  readonly [phase in Phase]: readonly number[]
} & { readonly together?: { readonly [phase in Phase]?: readonly boolean[] } }

/** Whether two order pairs order `phase` alike, groupings included. */
export function samePhase(a: Orders, b: Orders, phase: Phase): boolean {
  const ties = (orders: Orders) => (orders.together?.[phase] ?? []).map(String).join()
  return a[phase].join() === b[phase].join() && ties(a) === ties(b)
}

/** How an implementation's events are compared with a fixture's. */
export type Order = 'exact' | 'per-step-multiset'

/** Fields that hold a caller error's host-specific name or message (divergence D-1). */
export type HostSpecific = {
  /** An event type, or `result` or `thrown` for the final line. */
  readonly type: string
  /** JSON pointers and the values a line must hold there for the mask to apply. */
  readonly match?: { readonly [pointer: string]: JsonValue }
  readonly pointers: readonly string[]
}

/** One call's outcome in a data scenario, with its optional completion rank. */
export type StubCall = (
  | { readonly value: JsonValue }
  | { readonly error: { readonly code: ToolErrorCode; readonly message: string } }
  | { readonly throw: string }
) & { readonly rank?: number }

/** A stub tool of the data vocabulary: no `validate`, a boolean `needsApproval`. */
export type StubTool = {
  readonly name: string
  readonly description: string
  readonly inputSchema: { readonly [key: string]: JsonValue }
  readonly effect: Effect
  readonly idempotent?: boolean
  readonly needsApproval?: boolean
  readonly calls: { readonly [callId: string]: StubCall }
}

/** A whole scenario in the closed vocabulary of `events.schema.json` (`driver: "data"`). */
export type DataSetup = {
  readonly agent: {
    readonly name: string
    readonly instructions?: string
    readonly budget: Budget
    readonly maxParallelTools?: number
    readonly toolChoice?: ToolChoice
    readonly streamText?: 'live' | 'held'
    readonly endOn?: string
  }
  readonly model: { readonly id: string; readonly turns: readonly (readonly ModelStreamPart[])[] }
  readonly tools: readonly StubTool[]
  readonly clock: { readonly start: number; readonly step: number }
  readonly ids: { readonly prefix: string }
  readonly input: string
  readonly abortAfter?: number
  readonly resume?: { readonly answers: { readonly [callId: string]: ApprovalAnswer } }
}

/** What a code scenario's header holds: what the comparison needs (`driver: "code"`). */
export type CodeSetup = {
  readonly ids: { readonly prefix: string }
  readonly clock?: { readonly start: number; readonly step: number }
  readonly cassette?: string
  readonly format?: 'chat' | 'responses' | 'messages'
}

/** What a code scenario uses to build and record its runs. */
export type Harness = {
  /** The tool with gates on its check phase (`validate`) and its execution phase. */
  gate<Context>(tool: Tool<unknown, Context>): Tool<unknown, Context>
  /** Iterates the run, records its events and its result, and returns the result. */
  record<Output>(
    run: RunHandle<Output>,
    onEvent?: (event: AgentEvent, count: number) => void,
  ): Promise<RunResult<Output>>
  /** A model that yields each turn's parts in order and ignores its signal. */
  scripted(id: string, turns: readonly (readonly ModelStreamPart[])[]): ModelPort
  /** `fixedClock(start, step)` and `sequentialIds(prefix)`. */
  settings(start: number, step: number, prefix: string): { clock: Clock; ids: IdGen }
}

type Common = {
  /** The reference test file the scenario reproduces an entry of. */
  readonly source: string
  /** The fixture's file name, without `.jsonl`. */
  readonly case: string
  /** The snapshot entry: a title, a pattern, a template's or a dynamic call's source text. */
  readonly title: string
  /** Declares that the output does not depend on the order of either phase. */
  readonly exact?: true
  readonly hostSpecific?: readonly HostSpecific[]
}
export type DataScenario = Common & { readonly driver: 'data'; readonly setup: DataSetup }
export type CodeScenario = Common & {
  readonly driver: 'code'
  readonly setup: CodeSetup
  /** The most tool calls that can wait at a gate at once; 1 (no permutation) by default. */
  readonly parallel?: number
  run(harness: Harness): Promise<void>
}
export type Scenario = DataScenario | CodeScenario

/** The seed of the order pairs drawn for more than four calls. */
const ORDER_SEED = 1515
/** Up to this many calls, every pair of permutations runs; beyond, `SAMPLED_PAIRS` drawn pairs. */
const ALL_PAIRS_UP_TO = 4
const SAMPLED_PAIRS = 24
/** Beyond `ALL_PAIRS_UP_TO` calls, this many drawn groupings per phase, besides all together. */
const SAMPLED_GROUPINGS = 8

function permutations(n: number): number[][] {
  if (n <= 1) return [[0]]
  return permutations(n - 1).flatMap((rest) =>
    Array.from({ length: n }, (_, at) => [...rest.slice(0, at), n - 1, ...rest.slice(at)]),
  )
}

/** Every way to cut `n` ranks into consecutive groups, as tie flags; the all-apart one first. */
function cuts(n: number): boolean[][] {
  if (n <= 1) return [[]]
  return cuts(n - 1).flatMap((rest) => [
    [...rest, false],
    [...rest, true],
  ])
}

const identity = (n: number) => Array.from({ length: n }, (_, index) => index)
const byText = (a: readonly number[], b: readonly number[]) => a.join().localeCompare(b.join())

/**
 * The order pairs a scenario with `n` parallel calls runs under; the identity pair first. Every
 * pair of permutations (calls settling one macrotask apart), then, for one phase at a time while
 * the other keeps the identity order, every permutation with every cut of its ranks into groups
 * that settle in the same tick (lugos-u48, the groupings of M16 J-1).
 */
export function orderPairs(n: number): Orders[] {
  const straight = identity(n)
  const grouped = (orders: readonly (readonly [number[], boolean[]])[]): Orders[] =>
    (['check', 'execution'] as const).flatMap((phase) =>
      orders.map(([order, ties]) => ({
        check: phase === 'check' ? order : straight,
        execution: phase === 'execution' ? order : straight,
        together: { [phase]: ties },
      })),
    )
  if (n <= ALL_PAIRS_UP_TO) {
    const all = permutations(n).sort(byText)
    const pairs: Orders[] = all.flatMap((check) => all.map((execution) => ({ check, execution })))
    const tied = cuts(n).filter((ties) => ties.includes(true))
    return [
      ...pairs,
      ...grouped(all.flatMap((order) => tied.map((ties) => [order, ties] as const))),
    ]
  }
  const random = seededRandom(ORDER_SEED)
  const shuffled = () => {
    const order = identity(n)
    for (let index = n - 1; index > 0; index--) {
      const other = Math.floor(random.next() * (index + 1))
      ;[order[index], order[other]] = [order[other] ?? 0, order[index] ?? 0]
    }
    return order
  }
  const pairs: Orders[] = [{ check: identity(n), execution: identity(n) }]
  while (pairs.length < SAMPLED_PAIRS) pairs.push({ check: shuffled(), execution: shuffled() })
  const drawn: (readonly [number[], boolean[]])[] = [
    [identity(n), Array.from({ length: n - 1 }, () => true)],
  ]
  while (drawn.length < SAMPLED_GROUPINGS + 1) {
    const ties = Array.from({ length: n - 1 }, () => random.next() < 0.5)
    if (ties.includes(true)) drawn.push([shuffled(), ties])
  }
  return [...pairs, ...grouped(drawn)]
}

/**
 * The gates of one run. A call waiting at a gate is released only when nothing else can move
 * (after a macrotask, once every microtask has run): check-phase waiters first, then the waiter
 * of the lowest rank, with the next ranks its order releases together with it (lugos-u48). The k-th call to reach a phase's gate while others wait
 * there (or the first, once it is empty) takes rank `orders[phase][k]`, or k past the order.
 */
export function gates(orders: Orders) {
  type Waiter = { readonly phase: Phase; readonly rank: number; readonly release: () => void }
  const waiting: Waiter[] = []
  const arrivals: { [phase in Phase]: number } = { check: 0, execution: 0 }
  let ticking = false
  const schedule = () => {
    if (ticking || waiting.length === 0) return
    ticking = true
    setImmediate(tick)
  }
  const tick = () => {
    ticking = false
    const phase: Phase = waiting.some((waiter) => waiter.phase === 'check') ? 'check' : 'execution'
    const lowest = (): Waiter | undefined => {
      let next: Waiter | undefined
      for (const waiter of waiting) {
        if (waiter.phase === phase && (next === undefined || waiter.rank < next.rank)) next = waiter
      }
      return next
    }
    const ties = orders.together?.[phase] ?? []
    const released: Waiter[] = []
    for (let next = lowest(); next !== undefined; next = lowest()) {
      const previous = released.at(-1)
      if (previous !== undefined && !(next.rank === previous.rank + 1 && ties[previous.rank])) break
      waiting.splice(waiting.indexOf(next), 1)
      released.push(next)
    }
    if (released.length === 0) return
    if (!waiting.some((waiter) => waiter.phase === phase)) arrivals[phase] = 0
    for (const waiter of released) waiter.release()
    schedule()
  }
  const wait = (phase: Phase) =>
    new Promise<void>((release) => {
      const k = arrivals[phase]++
      waiting.push({ phase, rank: orders[phase][k] ?? k, release })
      schedule()
    })
  return <Context>(tool: Tool<unknown, Context>): Tool<unknown, Context> => {
    const validate = tool.validate
    return {
      ...tool,
      validate: {
        '~standard': {
          version: 1,
          vendor: validate?.['~standard'].vendor ?? 'lugos-conformance',
          async validate(value: unknown) {
            const result = validate ? await validate['~standard'].validate(value) : { value }
            await wait('check')
            return result
          },
        },
      },
      async execute(input, ctx) {
        let value: unknown
        try {
          value = await tool.execute(input, ctx)
        } catch (error) {
          await wait('execution')
          throw error
        }
        await wait('execution')
        return value
      },
    }
  }
}

/** A model that yields each turn's parts in order, ignores its signal, and throws past the turns. */
export function scripted(id: string, turns: readonly (readonly ModelStreamPart[])[]): ModelPort {
  let calls = 0
  return {
    id,
    async *stream() {
      const turn = turns[calls++]
      if (turn === undefined) throw new Error(`unscripted model call ${calls}`)
      yield* turn
    },
  }
}

/** The tool calls of each turn, by call id, so that ranks are compared within a batch. */
function batchesOf(turns: readonly (readonly ModelStreamPart[])[]): Map<string, number> {
  const batches = new Map<string, number>()
  turns.forEach((turn, index) => {
    for (const part of turn) if (part.type === 'tool-call') batches.set(part.callId, index)
  })
  return batches
}

/** Runs a data scenario: the agent, the stubs with their ranks, the abort and the resume. */
async function runData(setup: DataSetup, harness: Harness): Promise<void> {
  const batches = batchesOf(setup.model.turns)
  const settled = new Map<string, { promise: Promise<void>; resolve: () => void }>()
  const settledOf = (callId: string) => {
    let entry = settled.get(callId)
    if (entry === undefined) {
      let resolve = () => {}
      const promise = new Promise<void>((done) => {
        resolve = done
      })
      entry = { promise, resolve }
      settled.set(callId, entry)
    }
    return entry
  }
  const ranks = new Map<string, number>()
  for (const tool of setup.tools) {
    for (const [callId, call] of Object.entries(tool.calls)) {
      if (call.rank !== undefined) ranks.set(callId, call.rank)
    }
  }
  const tools = setup.tools.map((stub): Tool => {
    const { calls, name, description, inputSchema, effect, idempotent, needsApproval } = stub
    const gated = harness.gate({
      name,
      description,
      inputSchema,
      effect,
      ...(idempotent !== undefined && { idempotent }),
      ...(needsApproval !== undefined && { needsApproval }),
      async execute(_input, ctx) {
        const call = calls[ctx.callId]
        if (call === undefined) throw new Error(`no outcome for call ${ctx.callId}`)
        const rank = call.rank
        if (rank !== undefined) {
          for (const [other, otherRank] of ranks) {
            const sameBatch = batches.get(other) === batches.get(ctx.callId)
            if (sameBatch && otherRank < rank) await settledOf(other).promise
          }
        }
        if ('value' in call) return call.value
        if ('error' in call) return toolError(call.error.code, call.error.message)
        throw new Error(call.throw)
      },
    })
    return {
      ...gated,
      async execute(input, ctx) {
        try {
          return await gated.execute(input, ctx)
        } finally {
          settledOf(ctx.callId).resolve()
        }
      },
    }
  })
  const { agent: options, clock, ids } = setup
  const config: AgentConfig & { readonly output?: undefined } = {
    ...options,
    model: harness.scripted(setup.model.id, setup.model.turns),
    tools,
    ...harness.settings(clock.start, clock.step, ids.prefix),
  }
  const agent = defineAgent(config)
  const controller = new AbortController()
  const { abortAfter } = setup
  const onEvent = (_: AgentEvent, count: number) => {
    if (count === abortAfter) controller.abort()
  }
  const result = await harness.record(
    agent.run(setup.input, { signal: controller.signal }),
    onEvent,
  )
  const { resume } = setup
  if (resume === undefined || result.stopReason !== 'interrupted' || !result.state) return
  const state = result.state
  const approvals: { [requestId: string]: ApprovalAnswer } = {}
  for (const request of state.approvals) {
    const answer = request.call && resume.answers[request.call.callId]
    if (answer) approvals[request.requestId] = answer
  }
  const answers: Approvals = approvals
  await harness.record(
    agent.run(undefined, { resume: state, approvals: answers, signal: controller.signal }),
    onEvent,
  )
}

/** The canonical lines a scenario writes: its events, then its result or the error it threw. */
export async function runScenario(scenario: Scenario, orders?: Orders): Promise<string[]> {
  const events: AgentEvent[] = []
  let final: { result: RunResult<unknown> } | { thrown: JsonValue } | undefined
  const gate = orders ? gates(orders) : <Context>(tool: Tool<unknown, Context>) => tool
  const harness: Harness = {
    gate,
    async record(run, onEvent) {
      for await (const event of run) {
        events.push(event)
        onEvent?.(event, events.length)
      }
      const result = await run.result
      final = { result }
      return result
    },
    scripted,
    settings: (start, step, prefix) => ({
      clock: fixedClock(start, step),
      ids: sequentialIds(prefix),
    }),
  }
  try {
    if (scenario.driver === 'data') await runData(scenario.setup, harness)
    else await scenario.run(harness)
  } catch (error) {
    if (!(error instanceof LugosError)) throw error
    final = { thrown: { name: error.name, code: error.code, message: error.message } }
  }
  if (final === undefined) throw new Error(`${nameOf(scenario)}: it recorded no run`)
  return [...events, final].map(canonicalize)
}

const nameOf = (scenario: Scenario) => `${scenario.source}#${scenario.case}`

/** How many calls of a scenario can wait at a gate at once. */
function parallelOf(scenario: Scenario): number {
  if (scenario.driver === 'code') return scenario.parallel ?? 1
  const counts = scenario.setup.model.turns.map(
    (turn) => turn.filter((part) => part.type === 'tool-call').length,
  )
  return Math.max(1, ...counts)
}

/**
 * Runs `scenario` under every order pair and returns its fixture: the header line and the
 * identity pair's lines. It is `exact` when every pair gave the same lines. Otherwise it fails if
 * the scenario is declared `exact`, naming the phases whose order changes the output, or if one
 * pair's lines differ from the fixture even per step, which no comparison could accept.
 */
export async function generateFixture(
  scenario: Scenario,
  pin = '',
): Promise<{ order: Order; lines: string[] }> {
  const pairs = orderPairs(parallelOf(scenario))
  const runs: { orders: Orders; lines: string[] }[] = []
  for (const orders of pairs) runs.push({ orders, lines: await runScenario(scenario, orders) })
  const [baseline] = runs
  if (baseline === undefined) throw new Error(`${nameOf(scenario)}: no order pair`)
  const text = baseline.lines.join('\n')
  const differing = runs.filter((run) => run.lines.join('\n') !== text)
  const order: Order = differing.length === 0 ? 'exact' : 'per-step-multiset'
  if (scenario.exact && order !== 'exact') {
    const first = pairs[0] ?? { check: [], execution: [] }
    const phases: string[] = []
    if (differing.some((run) => samePhase(run.orders, first, 'execution'))) phases.push('check')
    if (differing.some((run) => samePhase(run.orders, first, 'check'))) phases.push('execution')
    if (phases.length === 0) phases.push('check and execution')
    throw new Error(
      `${nameOf(scenario)} is declared exact, but its output depends on the order in which the calls complete their ${phases.join(' and ')} phase`,
    )
  }
  const { hostSpecific } = scenario
  const options = {
    order,
    prefix: scenario.setup.ids.prefix,
    ...(hostSpecific && { hostSpecific }),
  }
  for (const run of differing) {
    const problems = compareEventLines(baseline.lines, run.lines, options)
    if (problems.length > 0) {
      throw new Error(
        `${nameOf(scenario)}: under check order ${run.orders.check.join()} and execution order ${run.orders.execution.join()}, ${problems.join('; ')}`,
      )
    }
  }
  const header = {
    fixture: 'events',
    version: 1,
    pin,
    source: scenario.source,
    title: scenario.title,
    driver: scenario.driver,
    order,
    setup: scenario.setup,
    ...(scenario.hostSpecific && { hostSpecific: scenario.hostSpecific }),
  }
  return { order, lines: [canonicalize(header), ...baseline.lines] }
}

/** The file stem of a reference test file: `packages/core/test/acceptance/text-run.test.ts` → `text-run`. */
export const stemOf = (source: string) => (source.split('/').pop() ?? '').replace(/\.test\.ts$/, '')

/**
 * Every event fixture, by path relative to the repository root. Each header must follow `schema`
 * (`conformance/schema/events.schema.json`), or the generator fails naming the fixture.
 */
export async function eventFixtures(
  scenarios: readonly Scenario[],
  pin: string,
  schema: { readonly [keyword: string]: unknown },
): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  const stems = new Map<string, string>()
  for (const scenario of scenarios) {
    const stem = stemOf(scenario.source)
    const owner = stems.get(stem) ?? scenario.source
    if (owner !== scenario.source) {
      throw new Error(`${scenario.source} and ${owner} share the fixture folder ${stem}`)
    }
    stems.set(stem, owner)
    const path = `conformance/fixtures/events/${stem}/${scenario.case}.jsonl`
    if (files.has(path)) throw new Error(`${path}: two scenarios write it`)
    const { lines } = await generateFixture(scenario, pin)
    const problems = checkSchema(schema, JSON.parse(lines[0] ?? 'null'))
    if (problems.length > 0) throw new Error(`${path}: its header ${problems.join('; ')}`)
    files.set(path, `${lines.join('\n')}\n`)
  }
  return files
}

type Header = {
  readonly source: string
  readonly title: string
  readonly driver: 'data' | 'code'
  readonly order: Order
  readonly setup: DataSetup | CodeSetup
  readonly hostSpecific?: readonly HostSpecific[]
}

/**
 * Reruns a fixture's scenario as an implementation does, with no gate, and compares its lines
 * with the fixture's in the fixture's mode. A data fixture runs from its header alone; a code
 * fixture runs the scenario of `scenarios` with the same source and case. Empty when they agree.
 */
export async function replayFixture(
  path: string,
  text: string,
  scenarios: readonly Scenario[],
): Promise<string[]> {
  const [first = '', ...lines] = text.trimEnd().split('\n')
  const header: Header = JSON.parse(first)
  const name = (path.split('/').pop() ?? '').replace(/\.jsonl$/, '')
  const common = { source: header.source, case: name, title: header.title }
  let scenario: Scenario | undefined
  if (header.driver === 'data' && 'agent' in header.setup) {
    scenario = { ...common, driver: 'data', setup: header.setup }
  } else {
    scenario = scenarios.find(
      (candidate) =>
        candidate.driver === 'code' &&
        candidate.source === header.source &&
        candidate.case === name,
    )
  }
  if (scenario === undefined) return [`${path}: no scenario reproduces it`]
  const actual = await runScenario(scenario)
  const { hostSpecific } = header
  const options = {
    order: header.order,
    prefix: header.setup.ids.prefix,
    ...(hostSpecific && { hostSpecific }),
  }
  return compareEventLines(lines, actual, options).map((problem) => `${path}: ${problem}`)
}

type Json = JsonValue
type JsonObject = { readonly [key: string]: Json }

const isList = (value: Json | undefined): value is readonly Json[] => Array.isArray(value)
const isRecord = (value: Json | undefined): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The value at a JSON pointer, or `undefined`. */
function at(value: Json, pointer: string): Json | undefined {
  let current: Json | undefined = value
  for (const raw of pointer.split('/').slice(1)) {
    const key = raw.replaceAll('~1', '/').replaceAll('~0', '~')
    if (isList(current)) current = current[Number(key)]
    else if (isRecord(current)) current = current[key]
    else return undefined
  }
  return current
}

/** `value` with the value at `pointer` replaced by a mark, when it exists. */
function masked(value: Json, pointer: string): Json {
  const [, head, ...rest] = pointer.split('/')
  if (head === undefined) return value
  const key = head.replaceAll('~1', '/').replaceAll('~0', '~')
  const inner = (item: Json) =>
    rest.length === 0 ? '<host-specific>' : masked(item, `/${rest.join('/')}`)
  if (isList(value)) {
    const index = Number(key)
    const item = value[index]
    if (item === undefined) return value
    return value.map((element, position) => (position === index ? inner(element) : element))
  }
  if (isRecord(value)) {
    const item = value[key]
    if (item === undefined) return value
    return { ...value, [key]: inner(item) }
  }
  return value
}

/** The kind of a line: its event type, or `result` or `thrown` for the final line. */
function kindOf(value: Json): string {
  if (!isRecord(value)) return ''
  if (typeof value.type === 'string') return value.type
  return Object.keys(value)[0] ?? ''
}

function mask(value: Json, rules: readonly HostSpecific[]): Json {
  let result = value
  for (const rule of rules) {
    if (kindOf(value) !== rule.type) continue
    const matches = Object.entries(rule.match ?? {}).every(
      ([pointer, expected]) => canonicalize(at(value, pointer) ?? null) === canonicalize(expected),
    )
    if (matches) for (const pointer of rule.pointers) result = masked(result, pointer)
  }
  return result
}

/** A renaming of drawn ids, both ways, so that it stays a bijection. */
type Renaming = {
  readonly forward: ReadonlyMap<string, string>
  readonly backward: ReadonlyMap<string, string>
}

/** Extends `renaming` so that `actual` maps onto `expected`, or returns `undefined`. */
function matchValues(
  expected: Json,
  actual: Json,
  renaming: Renaming,
  ids: RegExp,
): Renaming | undefined {
  if (typeof expected === 'string' && typeof actual === 'string') {
    const split = (text: string) => text.split(ids)
    const a = split(expected)
    const b = split(actual)
    if (a.length !== b.length) return undefined
    let current = renaming
    for (let index = 0; index < a.length; index++) {
      const x = a[index] ?? ''
      const y = b[index] ?? ''
      if (index % 2 === 0) {
        if (x !== y) return undefined
        continue
      }
      const mapped = current.forward.get(y)
      const back = current.backward.get(x)
      if (mapped === undefined && back === undefined) {
        current = {
          forward: new Map(current.forward).set(y, x),
          backward: new Map(current.backward).set(x, y),
        }
      } else if (mapped !== x || back !== y) return undefined
    }
    return current
  }
  if (isList(expected) && isList(actual)) {
    if (expected.length !== actual.length) return undefined
    let current: Renaming | undefined = renaming
    for (let index = 0; index < expected.length && current; index++) {
      current = matchValues(expected[index] ?? null, actual[index] ?? null, current, ids)
    }
    return current
  }
  if (isRecord(expected) && isRecord(actual)) {
    const keys = Object.keys(expected).sort()
    if (keys.join('\u0000') !== Object.keys(actual).sort().join('\u0000')) return undefined
    let current: Renaming | undefined = renaming
    for (const key of keys) {
      if (!current) return undefined
      current = matchValues(expected[key] ?? null, actual[key] ?? null, current, ids)
    }
    return current
  }
  return expected === actual ? renaming : undefined
}

/**
 * In `per-step-multiset` mode, the final result line compares by its stop reason and output only
 * (ADR 0018, section 4): the rest of a result, such as an interrupt state's lists, follows the
 * order in which the calls settled.
 */
function outcomeOf(value: Json): Json {
  if (kindOf(value) !== 'result' || !isRecord(value)) return value
  const result = value.result
  if (!isRecord(result)) return value
  const { stopReason, output } = result
  return {
    result: {
      ...(stopReason !== undefined && { stopReason }),
      ...(output !== undefined && { output }),
    },
  }
}

/** Lines outside steps: compared in place even in `per-step-multiset` mode. */
const OUTSIDE = new Set(['run.started', 'run.finished', 'run.error', 'result', 'thrown'])

/** Splits lines into segments: a line outside steps alone, or a step's lines (indexes). */
function segmentsOf(values: readonly Json[]): number[][] {
  const segments: number[][] = []
  let step: number[] | undefined
  values.forEach((value, index) => {
    const kind = kindOf(value)
    if (OUTSIDE.has(kind)) {
      step = undefined
      segments.push([index])
    } else if (kind === 'step.started' || step === undefined) {
      step = [index]
      segments.push(step)
    } else step.push(index)
  })
  return segments
}

/**
 * The differences between a fixture's event lines and an implementation's, each naming a line
 * (1-based in the fixture file, the header being line 1). `exact` compares line by line; in
 * `per-step-multiset` mode each step's lines compare as a multiset and the other lines in place,
 * with one renaming of the ids `prefix` draws over the whole fixture, built at each id's first
 * occurrence. Masked host-specific fields are skipped in both modes. Empty when they agree.
 */
export function compareEventLines(
  expected: readonly string[],
  actual: readonly string[],
  options: {
    readonly order: Order
    readonly prefix: string
    readonly hostSpecific?: readonly HostSpecific[]
  },
): string[] {
  const rules = options.hostSpecific ?? []
  const parse = (lines: readonly string[]): Json[] =>
    lines.map((line) => {
      const value = mask(JSON.parse(line), rules)
      return options.order === 'exact' ? value : outcomeOf(value)
    })
  const want = parse(expected)
  const got = parse(actual)
  if (options.order === 'exact') {
    for (let index = 0; index < Math.max(want.length, got.length); index++) {
      const a = want[index]
      const b = got[index]
      const x = a === undefined ? 'nothing' : canonicalize(a)
      const y = b === undefined ? 'nothing' : canonicalize(b)
      if (x !== y) return [`line ${index + 2}: expected ${x}, got ${y}`]
    }
    return []
  }
  const escaped = options.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const ids = new RegExp(`(${escaped}\\d+)`, 'g')
  const left = segmentsOf(want)
  const right = segmentsOf(got)
  const shape = (segments: number[][], values: Json[]) =>
    segments
      .map((segment) => `${kindOf(values[segment[0] ?? 0] ?? null)}×${segment.length}`)
      .join(' ')
  if (shape(left, want) !== shape(right, got)) {
    return [`the steps differ: expected ${shape(left, want)}, got ${shape(right, got)}`]
  }
  let deepest = 0
  const solve = (segment: number, renaming: Renaming): Renaming | undefined => {
    deepest = Math.max(deepest, segment)
    const wanted = left[segment]
    const offered = right[segment]
    if (wanted === undefined || offered === undefined) return renaming
    const assign = (
      position: number,
      used: ReadonlySet<number>,
      current: Renaming,
    ): Renaming | undefined => {
      const index = wanted[position]
      if (index === undefined) return solve(segment + 1, current)
      for (const candidate of offered) {
        if (used.has(candidate)) continue
        const next = matchValues(want[index] ?? null, got[candidate] ?? null, current, ids)
        const solved = next && assign(position + 1, new Set(used).add(candidate), next)
        if (solved) return solved
      }
      return undefined
    }
    return assign(0, new Set(), renaming)
  }
  const empty: Renaming = { forward: new Map(), backward: new Map() }
  if (solve(0, empty)) return []
  const line = (left[deepest]?.[0] ?? 0) + 2
  return [
    `line ${line}: no renaming of the ids maps the lines from there onto the fixture, per step`,
  ]
}
