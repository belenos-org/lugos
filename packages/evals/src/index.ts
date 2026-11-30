// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The public API of @lugos/evals: deterministic scorers and golden-set reports (ADR 0004,
// section 5). Only what this file exports is public.

export type { JsonCase } from './domain/dataset.ts'
export { readCases } from './domain/dataset.ts'
export { formatReport } from './domain/markdown.ts'
export type { Passage } from './domain/passages.ts'
export type { CaseScores, GoldenSetReport, ScorerSummary } from './domain/report.ts'
export type { EvalCase, ScoredRun, ScoreResult, ScorerInput } from './domain/score.ts'
export type { CitedAccessor, Forbidden } from './domain/scorers.ts'
export type { ThresholdCheck } from './domain/thresholds.ts'
export { checkThresholds } from './domain/thresholds.ts'
export type { GoldenSet } from './runtime/golden-set.ts'
export { runGoldenSet } from './runtime/golden-set.ts'
export type { Scorer, ValidatingSchema } from './runtime/scorers.ts'
export {
  abstainedCorrectly,
  citationsInContext,
  defineScorer,
  noForbiddenSource,
  schemaValid,
} from './runtime/scorers.ts'
