// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// defineScorer and the four built-in scorers (ADR 0004, section 5).
import { LugosConfigError } from '@lugos/core'
import {
  checkName,
  checkScore,
  type EvalCase,
  type ScoredRun,
  type ScoreResult,
  type ScorerInput,
} from '../domain/score.ts'
import {
  type CitedAccessor,
  type Forbidden,
  scoreAbstention,
  scoreCitations,
  scoreForbidden,
} from '../domain/scorers.ts'
import { scoreTrajectory, type TrajectoryOptions } from '../domain/trajectory.ts'

/** A named scorer. `score` scores one run of a case, or reports it as not scored. */
export type Scorer<Case extends EvalCase = EvalCase> = {
  readonly name: string
  readonly score: (input: ScorerInput<Case>) => Promise<ScoreResult>
}

/** Defines a scorer; a score outside [0, 1] rejects with `LugosConfigError`. */
export function defineScorer<Case extends EvalCase = EvalCase>(definition: {
  readonly name: string
  readonly score: (input: ScorerInput<Case>) => ScoreResult | Promise<ScoreResult>
}): Scorer<Case> {
  const name = checkName(definition.name)
  return { name, score: async (input) => checkScore(name, await definition.score(input)) }
}

/** Scores 1 when the caller's `abstained(run)` matches the case's `shouldAbstain`. */
export function abstainedCorrectly(options: {
  readonly abstained: (run: ScoredRun) => boolean
}): Scorer {
  return defineScorer({
    name: 'abstainedCorrectly',
    score: (input) => scoreAbstention(input, options.abstained),
  })
}

/** Scores the share of cited passage ids retrieved in the run, from `tool` or any retrieval tool. */
export function citationsInContext(options: {
  readonly cited: CitedAccessor
  readonly tool?: string
}): Scorer {
  return defineScorer({
    name: 'citationsInContext',
    score: (input) => scoreCitations(input, options.cited, options.tool),
  })
}

/** Scores 1 when no retrieved or cited passage is forbidden. */
export function noForbiddenSource(options: {
  readonly forbidden: Forbidden
  readonly cited?: CitedAccessor
  readonly tool?: string
}): Scorer {
  // A cited id alone is not a Passage, so a predicate could never judge it (lugos-qo5).
  if (typeof options.forbidden === 'function' && options.cited !== undefined)
    throw new LugosConfigError(
      'noForbiddenSource: cited is checked against a list of forbidden ids, not a predicate; list the ids to forbid citations too',
    )
  return defineScorer({
    name: 'noForbiddenSource',
    score: (input) => scoreForbidden(input, options.forbidden, options.cited, options.tool),
  })
}

/** The part of a Standard Schema that `schemaValid` uses. */
export type ValidatingSchema = {
  readonly '~standard': {
    readonly validate: (
      value: unknown,
    ) =>
      | { readonly issues?: readonly unknown[] | undefined }
      | Promise<{ readonly issues?: readonly unknown[] | undefined }>
  }
}

/** Scores 1 when the run's output validates against `schema`. */
export function schemaValid(schema: ValidatingSchema): Scorer {
  return defineScorer({
    name: 'schemaValid',
    score: async (input) => {
      const { issues } = await schema['~standard'].validate(input.result.output)
      return { score: issues === undefined ? 1 : 0 }
    },
  })
}

/** Scores 1 when the run's tool calls match the case's expected trajectory, else 0. */
export function trajectoryMatch(options: TrajectoryOptions): Scorer {
  return defineScorer({
    name: 'trajectoryMatch',
    score: (input) => scoreTrajectory(input, options),
  })
}
