// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The public API of @lugos/evals: deterministic scorers and golden-set reports (ADR 0004,
// section 5). Only what this file exports is public.

export type { Agreement, LabelPair } from './domain/agreement.ts'
export { agreement } from './domain/agreement.ts'
export type { RunCase, RunSource } from './domain/cases.ts'
export { caseFromRun } from './domain/cases.ts'
export type {
  CompareOptions,
  ReportComparison,
  ScorerComparison,
  Unpaired,
} from './domain/comparison.ts'
export { compareReports, formatComparison } from './domain/comparison.ts'
export type { JsonCase } from './domain/dataset.ts'
export { formatCases, readCases } from './domain/dataset.ts'
export type { Feedback, FeedbackLink } from './domain/feedback.ts'
export { feedbackFrom, formatFeedback } from './domain/feedback.ts'
export { formatReport } from './domain/markdown.ts'
export type { Passage } from './domain/passages.ts'
export type {
  CaseScores,
  GoldenSetReport,
  ScorerSummary,
  SuiteStats,
  TrialScores,
  TrialStats,
} from './domain/report.ts'
export type {
  EvalCase,
  Expected,
  NotScoredCode,
  ScoredRun,
  ScoreResult,
  ScorerInput,
  TrajectoryEntry,
} from './domain/score.ts'
export type { CitedAccessor, Forbidden } from './domain/scorers.ts'
export type { ThresholdCheck } from './domain/thresholds.ts'
export { checkThresholds } from './domain/thresholds.ts'
export type {
  ArgsMode,
  ArgsRule,
  TrajectoryOptions,
  TrajectoryOrder,
} from './domain/trajectory.ts'
export type { GoldenSet, SummaryInput, SummaryScorer } from './runtime/golden-set.ts'
export { defineSummaryScorer, runGoldenSet } from './runtime/golden-set.ts'
export {
  embeddingSimilarity,
  exactMatch,
  includes,
  jsonMatch,
  regexMatch,
} from './runtime/heuristics.ts'
export type {
  JudgeOptions,
  JudgeScale,
  PairwiseCompare,
  PairwiseResult,
  PairwiseVerdict,
} from './runtime/judge.ts'
export { judgeScorer, pairwiseJudge, pairwiseScorer } from './runtime/judge.ts'
export type { OnlineOptions, ScoredAgent } from './runtime/online.ts'
export { scoredAgent } from './runtime/online.ts'
export type { Scorer, ValidatingSchema } from './runtime/scorers.ts'
export {
  abstainedCorrectly,
  citationsInContext,
  defineScorer,
  noForbiddenSource,
  schemaValid,
  trajectoryMatch,
} from './runtime/scorers.ts'
