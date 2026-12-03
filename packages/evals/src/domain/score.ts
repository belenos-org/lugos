// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Scorer results and inputs (ADR 0004, section 5). A run is not scored rather than scored 0
// when the scorer cannot judge it.
import type { AgentEvent, JsonValue, RunResult, Usage } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'

/** Why a run was not scored; a scorer that sets no code means `not_applicable` (ADR 0014, section 2). */
export type NotScoredCode = 'not_applicable' | 'output_invalid' | 'judge_failed' | 'scorer_failed'

/**
 * A score in [0, 1], or the reason why the run was not scored. Not scored is never 0. A judge
 * adds its reasoning (`explanation`), its `label` and its own `usage`.
 */
export type ScoreResult = (
  | { readonly score: number }
  | { readonly notScored: string; readonly code?: NotScoredCode }
) & {
  readonly explanation?: string
  readonly label?: string
  readonly usage?: Usage
}

/** One tool call the model asked for: its arguments as JSON, or their text when not JSON. */
export type TrajectoryEntry =
  | { readonly name: string; readonly input: JsonValue }
  | { readonly name: string; readonly raw: string }

/** What a case expects: the run's output and the tool calls the model asks for. */
export type Expected = {
  readonly output?: JsonValue
  readonly trajectory?: readonly TrajectoryEntry[]
}

/**
 * One case of a golden set. `shouldAbstain` labels the expected abstention, if known, and
 * `expected` the expected output and trajectory.
 */
export type EvalCase = {
  readonly id: string
  readonly shouldAbstain?: boolean
  readonly expected?: Expected
}

/** A run to score: its events and the `RunResult` folded from them. */
export type ScoredRun = { readonly events: readonly AgentEvent[]; readonly result: RunResult }

/** What a scorer receives: the case and the run of that case. */
export type ScorerInput<Case extends EvalCase = EvalCase> = ScoredRun & { readonly case: Case }

/** Throws when a scorer returned a score outside [0, 1]: a programming error of that scorer. */
export function checkScore(name: string, result: ScoreResult): ScoreResult {
  // The type forbids anything else, but a scorer compiled without it must still fail by name.
  if (
    typeof result !== 'object' ||
    result === null ||
    !('score' in result || 'notScored' in result)
  )
    throw new LugosConfigError(
      `scorer ${name} returned ${JSON.stringify(result)}, not { score } or { notScored }`,
    )
  if ('score' in result && !(result.score >= 0 && result.score <= 1)) {
    throw new LugosConfigError(`scorer ${name} returned ${result.score}, outside [0, 1]`)
  }
  return result
}

/** Throws on an empty name, which the golden-set report could not key. */
export function checkName(name: string): string {
  if (name === '') throw new LugosConfigError('a scorer needs a non-empty name')
  return name
}
