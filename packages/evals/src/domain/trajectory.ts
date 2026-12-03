// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Trajectories and their matching (ADR 0014, sections 3 and 4). A trajectory is a multiset of
// tool calls: a call repeated twice must be matched twice, by a maximum bipartite matching.
import type { AgentEvent, JsonValue, ToolCall } from '@lugos/core'
import type { ScoreResult, ScorerInput, TrajectoryEntry } from './score.ts'

/** How a trajectory's order is compared, named from the actual run. */
export type TrajectoryOrder = 'same' | 'anyOrder' | 'includes' | 'onlyExpected'

/** How a tool call's arguments are compared. */
export type ArgsMode = 'exact' | 'ignore' | 'partial'

/** A tool's own rule: an argument mode, or a comparator of the actual and expected arguments. */
export type ArgsRule = ArgsMode | ((actual: JsonValue, expected: JsonValue) => boolean)

/** `args` defaults to `exact`; a rule in `tools`, keyed by tool name, wins over it. */
export type TrajectoryOptions = {
  readonly order: TrajectoryOrder
  readonly args?: ArgsMode
  readonly tools?: { readonly [tool: string]: ArgsRule }
}

/** The entry of one tool call: its input parsed as JSON, or kept as `raw` text. */
export function trajectoryEntry({
  name,
  input,
}: Pick<ToolCall, 'name' | 'input'>): TrajectoryEntry {
  try {
    const parsed: JsonValue = JSON.parse(input)
    return { name, input: parsed }
  } catch {
    return { name, raw: input }
  }
}

/** The tool calls the model asked for, in order: denied ones included. */
export function trajectoryOf(events: readonly AgentEvent[]): TrajectoryEntry[] {
  return events.flatMap((event) =>
    event.type === 'tool.call' ? [trajectoryEntry(event.call)] : [],
  )
}

type JsonObject = { readonly [key: string]: JsonValue }

function isObject(value: JsonValue): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Deep equality of JSON values, or with `partial` of the expected keys only; key order is free. */
export function equal(a: JsonValue, b: JsonValue, partial = false): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => equal(item, b[index] ?? null))
    )
  }
  if (!isObject(a) || !isObject(b)) return a === b
  const keys = Object.keys(b)
  if (!partial && Object.keys(a).length !== keys.length) return false
  return keys.every((key) => {
    const actual = a[key]
    const expected = b[key]
    return actual !== undefined && expected !== undefined && equal(actual, expected, partial)
  })
}

function argsMatch(actual: TrajectoryEntry, expected: TrajectoryEntry, rule: ArgsRule): boolean {
  if (rule === 'ignore') return true
  if ('raw' in actual || 'raw' in expected) {
    const text = (entry: TrajectoryEntry) => ('raw' in entry ? entry.raw : entry.input)
    if (typeof rule === 'function') return rule(text(actual), text(expected))
    return 'raw' in actual && 'raw' in expected && actual.raw === expected.raw
  }
  if (typeof rule === 'function') return rule(actual.input, expected.input)
  return equal(actual.input, expected.input, rule === 'partial')
}

/** The size of a maximum matching between `left` and `right` items (augmenting paths). */
function maxMatching(left: number, right: number, fits: (i: number, j: number) => boolean): number {
  const owner: (number | undefined)[] = new Array(right).fill(undefined)
  const assign = (i: number, seen: boolean[]): boolean => {
    for (let j = 0; j < right; j += 1) {
      if (seen[j] || !fits(i, j)) continue
      seen[j] = true
      const holder = owner[j]
      if (holder === undefined || assign(holder, seen)) {
        owner[j] = i
        return true
      }
    }
    return false
  }
  let size = 0
  for (let i = 0; i < left; i += 1) if (assign(i, new Array(right).fill(false))) size += 1
  return size
}

/** 1 when the run's tool calls match `case.expected.trajectory` under `options`, else 0. */
export function scoreTrajectory(input: ScorerInput, options: TrajectoryOptions): ScoreResult {
  const expected = input.case.expected?.trajectory
  if (expected === undefined) {
    return { notScored: `case ${input.case.id} has no expected trajectory`, code: 'not_applicable' }
  }
  const actual = trajectoryOf(input.events)
  const fits = (i: number, j: number): boolean => {
    const call = actual[i]
    const wanted = expected[j]
    if (call === undefined || wanted === undefined || call.name !== wanted.name) return false
    // An own key only, so that a tool named like an Object method gets no inherited rule.
    const own = options.tools && Object.hasOwn(options.tools, wanted.name)
    return argsMatch(call, wanted, (own && options.tools?.[wanted.name]) || options.args || 'exact')
  }
  const matched = () => maxMatching(actual.length, expected.length, fits)
  const passed = {
    same: () => actual.length === expected.length && actual.every((_, i) => fits(i, i)),
    anyOrder: () => actual.length === expected.length && matched() === actual.length,
    includes: () => matched() === expected.length,
    onlyExpected: () => matched() === actual.length,
  }[options.order]()
  return { score: passed ? 1 : 0 }
}
