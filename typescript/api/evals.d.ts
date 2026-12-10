// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// domain/agreement.d.ts
/** One item labelled by the judge and by a human. */
export type LabelPair = {
    readonly id: string;
    readonly judge: string;
    readonly human: string;
};
/** Observed agreement, and Cohen's kappa (`null` when chance agreement is 1). */
export type Agreement = {
    readonly agreement: number;
    readonly kappa: number | null;
};
/**
 * The share of pairs where judge and human agree (p_o), and Cohen's kappa
 * κ = (p_o − p_e) / (1 − p_e), where p_e is the agreement expected by chance from each rater's
 * label shares. A repeated id, or no pair, throws `LugosConfigError`.
 */
export declare function agreement(pairs: readonly LabelPair[]): Agreement;
// domain/cases.d.ts
import type { AgentEvent, RunInput, RunRecord } from '@lugos/core';
import type { EvalCase, Expected } from './score.ts';
/**
 * A case recorded from a run: its input, and the output and trajectory it expects. A text-only
 * input is its text; an input with media parts keeps its parts, URLs included.
 */
export type RunCase = EvalCase & {
    readonly input: RunInput;
    readonly expected: Expected;
};
/** A finished run: its events with the caller's id and input, or a durable run record. */
export type RunSource = {
    readonly id: string;
    readonly input: RunInput;
    readonly events: readonly AgentEvent[];
} | {
    readonly record: RunRecord;
    readonly id?: string;
};
/**
 * Builds a case from a run that ended with stop reason `end`: its input, its output as
 * `expected.output` and the tool calls the model asked for as `expected.trajectory`. Any other
 * end, a missing end or a record not yet ended throws `LugosConfigError` naming why.
 */
export declare function caseFromRun(source: RunSource): RunCase;
// domain/comparison.d.ts
import { type GoldenSetReport } from './report.ts';
/**
 * One scorer over the cases scored in both reports: the mean difference (candidate − base), the
 * cases improved and regressed, the two-sided sign-test p-value and, on request, an interval.
 */
export type ScorerComparison = {
    readonly pairs: number;
    readonly meanDifference: number | null;
    readonly improved: readonly string[];
    readonly regressed: readonly string[];
    readonly signTestP: number;
    readonly interval?: readonly [number, number];
};
/** Ids or names found in the base report only, and in the candidate only. */
export type Unpaired = {
    readonly base: readonly string[];
    readonly candidate: readonly string[];
};
/** The comparison per scorer, and the case ids and scorer names found in one report only. */
export type ReportComparison = {
    readonly scorers: {
        readonly [scorer: string]: ScorerComparison;
    };
    readonly unpaired: {
        readonly cases: Unpaired;
        readonly scorers: Unpaired;
    };
};
/** `random` returns values in [0, 1); with `resamples`, it gives a bootstrap interval at `level`. */
export type CompareOptions = {
    readonly random?: () => number;
    readonly resamples?: number;
    readonly level?: number;
};
/** Compares `candidate` with `base`; with trials, the case scores are the case means. */
export declare function compareReports(base: GoldenSetReport, candidate: GoldenSetReport, options?: CompareOptions): ReportComparison;
/** Renders a comparison as Markdown: one row per scorer, sorted by name, then the unpaired ids. */
export declare function formatComparison(comparison: ReportComparison): string;
// domain/dataset.d.ts
import type { EvalCase } from './score.ts';
/** A case read from JSONL: an `EvalCase` with whatever other fields its line holds. */
export type JsonCase = EvalCase & {
    readonly [field: string]: unknown;
};
/**
 * Reads one JSON object per line, in file order; blank lines are skipped. A line that is not a
 * JSON object, has no string `id`, has a non-boolean `shouldAbstain`, an `expected` that is not
 * `{ output?, trajectory? }` or repeats an `id` throws `LugosConfigError` naming its line
 * (counted from 1).
 */
export declare function readCases(text: string): readonly JsonCase[];
/**
 * Writes `cases` as JSONL, one case per line, which `readCases` reads back deep-equal. The caller
 * writes the text where it wants: this package touches no file system.
 */
export declare function formatCases(cases: readonly EvalCase[]): string;
// domain/feedback.d.ts
import type { Clock } from '@lugos/core';
import type { NotScoredCode, ScoreResult } from './score.ts';
/** The caller's ids that tie a record to the scored run's trace, span or model response. */
export type FeedbackLink = {
    readonly traceId?: string;
    readonly spanId?: string;
    readonly responseId?: string;
};
/**
 * One scorer's result for one run: `value` when scored, else `error` (a not-scored code) and
 * `reason`. `at` comes from the caller's clock.
 */
export type Feedback = FeedbackLink & {
    readonly runId: string;
    readonly name: string;
    readonly at: number;
    readonly value?: number;
    readonly label?: string;
    readonly explanation?: string;
    readonly error?: NotScoredCode;
    readonly reason?: string;
};
/** One record per scorer, sorted by name; a result without a code reads as `not_applicable`. */
export declare function feedbackFrom(source: {
    readonly runId: string;
    readonly scores: {
        readonly [scorer: string]: ScoreResult;
    };
    readonly clock: Clock;
    readonly link?: FeedbackLink;
}): Feedback[];
/** Writes records as JSONL, one per line; the caller writes the file. */
export declare function formatFeedback(records: readonly Feedback[]): string;
// domain/markdown.d.ts
import { type GoldenSetReport } from './report.ts';
/** A table cell: pipes are escaped and line breaks folded, so a value cannot break the table. */
export declare function cell(text: string): string;
/**
 * Renders `report` as Markdown: the case count, one row per scorer with its mean (three
 * decimals, `no scored case` when none), scored and not-scored counts, then one row per case,
 * then, when the report has summaries, one row per summary scorer.
 */
export declare function formatReport(report: GoldenSetReport): string;
// domain/passages.d.ts
import type { AgentEvent, JsonValue } from '@lugos/core';
/** A retrieved passage, as the retrieval tool returns it. */
export type Passage = {
    readonly id: string;
    readonly documentId: string;
    readonly content: string;
    readonly similarity: number;
    readonly source: {
        readonly [key: string]: JsonValue;
    };
};
/** The passages a run retrieved, or why they cannot be known. */
export type Retrieved = {
    readonly passages: readonly Passage[];
} | {
    readonly notScored: string;
};
/**
 * Collects the passages of every value result of `tool`, or of any tool whose result has the
 * citation shape when `tool` is not given. A truncated result, which may hide a passage, or a
 * malformed passage makes the passages unknown, so that a hidden passage can never pass.
 */
export declare function retrievedPassages(events: readonly AgentEvent[], tool?: string): Retrieved;
// domain/report.d.ts
import type { ScoreResult } from './score.ts';
/** The scores of one case, keyed by scorer name. */
export type CaseScores = {
    readonly caseId: string;
    readonly runId?: string;
    readonly scores: {
        readonly [scorer: string]: ScoreResult;
    };
    readonly trials?: readonly TrialScores[];
    readonly stats?: {
        readonly [scorer: string]: TrialStats;
    };
};
/** The scores of one trial of a case. */
export type TrialScores = {
    readonly runId?: string;
    readonly scores: {
        readonly [scorer: string]: ScoreResult;
    };
};
/** One scorer over the trials of a case (ADR 0014, section 7). */
export type TrialStats = {
    readonly n: number;
    readonly passes: number;
    readonly mean: number | null;
    readonly variance: number | null;
    readonly flaky: boolean;
};
/** One scorer over the suite: `passAtK[k − 1]` and `passHatK[k − 1]` for k = 1 … trials. */
export type SuiteStats = {
    readonly mean: number | null;
    readonly standardError: number | null;
    readonly wilson?: readonly [number, number];
    readonly passAtK: readonly (number | null)[];
    readonly passHatK: readonly (number | null)[];
};
/** One scorer over the set: the mean of its scored cases (`null` when none), and the counts. */
export type ScorerSummary = {
    readonly mean: number | null;
    readonly scored: number;
    readonly notScored: number;
};
/** The JSON report of a golden set. Unscored cases are counted apart, never as 0. */
export type GoldenSetReport = {
    readonly cases: number;
    readonly scorers: {
        readonly [scorer: string]: ScorerSummary;
    };
    readonly results: readonly CaseScores[];
    readonly summaries?: {
        readonly [summary: string]: ScoreResult;
    };
    readonly suite?: {
        readonly [scorer: string]: SuiteStats;
    };
};
/** Throws on a repeated name, which would merge two columns of the report. */
export declare function checkUnique(what: string, names: readonly string[]): void;
/** Builds the report of `results`, scored by the scorers named `scorers`. */
export declare function buildReport(scorers: readonly string[], results: readonly CaseScores[]): GoldenSetReport;
/** The own entries of `record` sorted by key in code-unit order, whatever their insertion order. */
export declare function byName<T>(record: {
    readonly [name: string]: T;
}): readonly [string, T][];
// domain/score.d.ts
import type { AgentEvent, JsonValue, RunResult, Usage } from '@lugos/core';
/** Why a run was not scored; a scorer that sets no code means `not_applicable` (ADR 0014, section 2). */
export type NotScoredCode = 'not_applicable' | 'output_invalid' | 'judge_failed' | 'scorer_failed';
/**
 * A score in [0, 1], or the reason why the run was not scored. Not scored is never 0. A judge
 * adds its reasoning (`explanation`), its `label` and its own `usage`.
 */
export type ScoreResult = ({
    readonly score: number;
} | {
    readonly notScored: string;
    readonly code?: NotScoredCode;
}) & {
    readonly explanation?: string;
    readonly label?: string;
    readonly usage?: Usage;
};
/** One tool call the model asked for: its arguments as JSON, or their text when not JSON. */
export type TrajectoryEntry = {
    readonly name: string;
    readonly input: JsonValue;
} | {
    readonly name: string;
    readonly raw: string;
};
/** What a case expects: the run's output and the tool calls the model asks for. */
export type Expected = {
    readonly output?: JsonValue;
    readonly trajectory?: readonly TrajectoryEntry[];
};
/**
 * One case of a golden set. `shouldAbstain` labels the expected abstention, if known, and
 * `expected` the expected output and trajectory.
 */
export type EvalCase = {
    readonly id: string;
    readonly shouldAbstain?: boolean;
    readonly expected?: Expected;
};
/** A run to score: its events and the `RunResult` folded from them. */
export type ScoredRun = {
    readonly events: readonly AgentEvent[];
    readonly result: RunResult;
};
/** What a scorer receives: the case and the run of that case. */
export type ScorerInput<Case extends EvalCase = EvalCase> = ScoredRun & {
    readonly case: Case;
};
/** Throws when a scorer returned a score outside [0, 1]: a programming error of that scorer. */
export declare function checkScore(name: string, result: ScoreResult): ScoreResult;
/** Throws on an empty name, which the golden-set report could not key. */
export declare function checkName(name: string): string;
// domain/scorers.d.ts
import type { RunResult } from '@lugos/core';
import { type Passage } from './passages.ts';
import type { ScoredRun, ScoreResult, ScorerInput } from './score.ts';
/** Reads the passage ids an answer cites; the answer's format is the application's. */
export type CitedAccessor = (result: RunResult) => readonly string[];
/** 1 when the observed abstention matches the case's `shouldAbstain`; unlabelled cases are not scored. */
export declare function scoreAbstention(input: ScorerInput, abstained: (run: ScoredRun) => boolean): ScoreResult;
/** The share of distinct cited ids that were retrieved in the run. */
export declare function scoreCitations(input: ScorerInput, cited: CitedAccessor, tool?: string): ScoreResult;
/** Forbidden passage ids, or a predicate on a retrieved passage. */
export type Forbidden = readonly string[] | ((passage: Passage) => boolean);
/** 1 when no retrieved passage, and no cited id, is forbidden. */
export declare function scoreForbidden(input: ScorerInput, forbidden: Forbidden, cited?: CitedAccessor, tool?: string): ScoreResult;
// domain/stats.d.ts
import type { SuiteStats, TrialStats } from './report.ts';
/** One scorer over the scored trials of a case; a trial passes at a score ≥ `passAt`. */
export declare function trialStats(scores: readonly number[], passAt: number): TrialStats;
/**
 * One scorer over the suite, from each case's trial statistics. The mean and standard error are
 * over case means (trials averaged first); the Wilson interval only with one trial per case.
 */
export declare function suiteStats(cases: readonly TrialStats[], trials: number): SuiteStats;
// domain/thresholds.d.ts
import { type GoldenSetReport } from './report.ts';
/**
 * One scorer's threshold: its mean over scored cases, the minimum, and whether the mean reaches
 * it. A scorer with no scored case has `mean: null` and fails with `reason`.
 */
export type ThresholdCheck = {
    readonly scorer: string;
    readonly minimum: number;
} & ({
    readonly mean: number;
    readonly passed: boolean;
} | {
    readonly mean: null;
    readonly passed: false;
    readonly reason: 'no scored case';
});
/**
 * Checks each `{ [scorer]: minimum }` against the report's means, sorted by scorer name.
 * Not-scored cases never count as 0. A threshold naming a scorer the report lacks throws
 * `LugosConfigError`.
 */
export declare function checkThresholds(report: GoldenSetReport, thresholds: {
    readonly [scorer: string]: number;
}): readonly ThresholdCheck[];
// domain/trajectory.d.ts
import type { AgentEvent, JsonValue, ToolCall } from '@lugos/core';
import type { ScoreResult, ScorerInput, TrajectoryEntry } from './score.ts';
/** How a trajectory's order is compared, named from the actual run. */
export type TrajectoryOrder = 'same' | 'anyOrder' | 'includes' | 'onlyExpected';
/** How a tool call's arguments are compared. */
export type ArgsMode = 'exact' | 'ignore' | 'partial';
/** A tool's own rule: an argument mode, or a comparator of the actual and expected arguments. */
export type ArgsRule = ArgsMode | ((actual: JsonValue, expected: JsonValue) => boolean);
/** `args` defaults to `exact`; a rule in `tools`, keyed by tool name, wins over it. */
export type TrajectoryOptions = {
    readonly order: TrajectoryOrder;
    readonly args?: ArgsMode;
    readonly tools?: {
        readonly [tool: string]: ArgsRule;
    };
};
/** The entry of one tool call: its input parsed as JSON, or kept as `raw` text. */
export declare function trajectoryEntry({ name, input, }: Pick<ToolCall, 'name' | 'input'>): TrajectoryEntry;
/** The tool calls the model asked for, in order: denied ones included. */
export declare function trajectoryOf(events: readonly AgentEvent[]): TrajectoryEntry[];
/** Deep equality of JSON values, or with `partial` of the expected keys only; key order is free. */
export declare function equal(a: JsonValue, b: JsonValue, partial?: boolean): boolean;
/** 1 when the run's tool calls match `case.expected.trajectory` under `options`, else 0. */
export declare function scoreTrajectory(input: ScorerInput, options: TrajectoryOptions): ScoreResult;
// index.d.ts
export type { Agreement, LabelPair } from './domain/agreement.ts';
export { agreement } from './domain/agreement.ts';
export type { RunCase, RunSource } from './domain/cases.ts';
export { caseFromRun } from './domain/cases.ts';
export type { CompareOptions, ReportComparison, ScorerComparison, Unpaired, } from './domain/comparison.ts';
export { compareReports, formatComparison } from './domain/comparison.ts';
export type { JsonCase } from './domain/dataset.ts';
export { formatCases, readCases } from './domain/dataset.ts';
export type { Feedback, FeedbackLink } from './domain/feedback.ts';
export { feedbackFrom, formatFeedback } from './domain/feedback.ts';
export { formatReport } from './domain/markdown.ts';
export type { Passage } from './domain/passages.ts';
export type { CaseScores, GoldenSetReport, ScorerSummary, SuiteStats, TrialScores, TrialStats, } from './domain/report.ts';
export type { EvalCase, Expected, NotScoredCode, ScoredRun, ScoreResult, ScorerInput, TrajectoryEntry, } from './domain/score.ts';
export type { CitedAccessor, Forbidden } from './domain/scorers.ts';
export type { ThresholdCheck } from './domain/thresholds.ts';
export { checkThresholds } from './domain/thresholds.ts';
export type { ArgsMode, ArgsRule, TrajectoryOptions, TrajectoryOrder, } from './domain/trajectory.ts';
export type { GoldenSet, SummaryInput, SummaryScorer } from './runtime/golden-set.ts';
export { defineSummaryScorer, runGoldenSet } from './runtime/golden-set.ts';
export { embeddingSimilarity, exactMatch, includes, jsonMatch, regexMatch, } from './runtime/heuristics.ts';
export type { JudgeOptions, JudgeScale, PairwiseCompare, PairwiseResult, PairwiseVerdict, } from './runtime/judge.ts';
export { judgeScorer, pairwiseJudge, pairwiseScorer } from './runtime/judge.ts';
export type { OnlineOptions, ScoredAgent } from './runtime/online.ts';
export { scoredAgent } from './runtime/online.ts';
export type { Scorer, ValidatingSchema } from './runtime/scorers.ts';
export { abstainedCorrectly, citationsInContext, defineScorer, noForbiddenSource, schemaValid, trajectoryMatch, } from './runtime/scorers.ts';
// runtime/golden-set.d.ts
import type { AgentEvent } from '@lugos/core';
import { type GoldenSetReport } from '../domain/report.ts';
import { type EvalCase, type ScoreResult, type ScorerInput } from '../domain/score.ts';
import type { Scorer } from './scorers.ts';
/**
 * A golden set: its cases, how to run one (for example `agent.run(...)`), its scorers and summary
 * scorers. `trials` (default 1) runs each case that many times, `passAt` (default 1) is the score
 * a trial passes at, `concurrency` (default 1) bounds the runs and scorings in flight, and
 * `runIds` copies each run's id into the report.
 */
export type GoldenSet<Case extends EvalCase> = {
    readonly cases: readonly Case[];
    readonly run: (testCase: Case, trial: number) => AsyncIterable<AgentEvent> | Iterable<AgentEvent>;
    readonly scorers: readonly Scorer<Case>[];
    readonly summaryScorers?: readonly SummaryScorer<Case>[];
    readonly trials?: number;
    readonly passAt?: number;
    readonly concurrency?: number;
    readonly runIds?: boolean;
};
/** What a summary scorer receives for each run: the scorer input and the run's scores. */
export type SummaryInput<Case extends EvalCase = EvalCase> = ScorerInput<Case> & {
    readonly scores: {
        readonly [scorer: string]: ScoreResult;
    };
};
/** A named scorer over every run of the golden set, in case then trial order. */
export type SummaryScorer<Case extends EvalCase = EvalCase> = {
    readonly name: string;
    readonly score: (runs: readonly SummaryInput<Case>[]) => Promise<ScoreResult>;
};
/** Defines a summary scorer; a score outside [0, 1] rejects with `LugosConfigError`. */
export declare function defineSummaryScorer<Case extends EvalCase = EvalCase>(definition: {
    readonly name: string;
    readonly score: (runs: readonly SummaryInput<Case>[]) => ScoreResult | Promise<ScoreResult>;
}): SummaryScorer<Case>;
/**
 * Runs each case `trials` times, collects its events, folds its `RunResult` from them, and scores
 * it with every scorer, at most `concurrency` runs or scorings at once. Repeated case ids or
 * scorer names, and invalid options, throw `LugosConfigError` before any run.
 */
export declare function runGoldenSet<Case extends EvalCase>(set: GoldenSet<Case>): Promise<GoldenSetReport>;
// runtime/heuristics.d.ts
import type { EmbeddingPort } from '@lugos/core';
import { type Scorer } from './scorers.ts';
/** 1 when the output equals the expected output as JSON (key order free), else 0. */
export declare function exactMatch(): Scorer;
/** 1 when the output text contains the expected text, else 0; JSON values compare as JSON text. */
export declare function includes(): Scorer;
/**
 * 1 when the output, parsed when it is JSON text, equals the expected output once the keys in
 * `ignore` are removed at any depth, else 0.
 */
export declare function jsonMatch(options?: {
    readonly ignore?: readonly string[];
}): Scorer;
/** 1 when the output text matches the expected text read as a regular expression, else 0. */
export declare function regexMatch(): Scorer;
/**
 * The cosine similarity of the output and expected texts on the caller's embedder, floored at 0.
 * A zero vector has no direction, so it is not scored.
 */
export declare function embeddingSimilarity(options: {
    readonly embedder: EmbeddingPort;
}): Scorer;
// runtime/judge.d.ts
import type { Budget, Clock, IdGen, ModelPort } from '@lugos/core';
import type { EvalCase, NotScoredCode } from '../domain/score.ts';
import { type Scorer } from './scorers.ts';
/** A judge's scale: a score in [0, 1], or labels each mapped to a score in [0, 1]. */
export type JudgeScale = {
    readonly kind: 'score';
} | {
    readonly kind: 'labels';
    readonly labels: {
        readonly [label: string]: number;
    };
};
/** A judge agent: its name, the caller's model, rubric and budget, and optional clock and ids. */
export type JudgeOptions = {
    readonly name: string;
    readonly model: ModelPort;
    readonly rubric: string;
    readonly budget: Budget;
    readonly clock?: Clock;
    readonly ids?: IdGen;
};
/** Which output a pairwise judge prefers. */
export type PairwiseVerdict = 'baseline' | 'candidate' | 'tie';
/** A pairwise comparison: the verdict both orders agree on, else a tie, or not scored. */
export type PairwiseResult = {
    readonly verdict: PairwiseVerdict;
    readonly raw: readonly [PairwiseVerdict, PairwiseVerdict];
} | {
    readonly notScored: string;
    readonly code: NotScoredCode;
};
/** Compares a baseline and a candidate output for the same input. */
export type PairwiseCompare = (pair: {
    readonly input: string;
    readonly baseline: unknown;
    readonly candidate: unknown;
}) => Promise<PairwiseResult>;
/**
 * A scorer that asks a judge agent to grade the run's output against the rubric: the case input,
 * the actual output, `expected.output` and, with `trajectory: true`, the tool calls, as data.
 */
export declare function judgeScorer<Case extends EvalCase = EvalCase>(options: JudgeOptions & {
    readonly scale: JudgeScale;
    readonly trajectory?: boolean;
}): Scorer<Case>;
/**
 * A comparison of two outputs by a judge agent, run in both orders: the baseline shown first,
 * then the candidate. A verdict counts only when both orders agree; otherwise it is a tie.
 */
export declare function pairwiseJudge(options: JudgeOptions): PairwiseCompare;
/**
 * Scores the run's output against the case's baseline, read with the caller's `baselineOf`:
 * candidate 1, tie 0.5, baseline 0. A case without a baseline is not scored.
 */
export declare function pairwiseScorer<Case extends EvalCase = EvalCase>(compare: PairwiseCompare, baselineOf: (testCase: Case) => unknown): Scorer<Case>;
// runtime/online.d.ts
import type { Agent, Clock } from '@lugos/core';
import { type Feedback, type FeedbackLink } from '../domain/feedback.ts';
import type { ScorerInput } from '../domain/score.ts';
import type { Scorer } from './scorers.ts';
/**
 * `sample(run)` chooses the runs to score (no default rate); results go to `sink`, timed by
 * `clock` and linked by `link(runId)`. At most `maxPending` scorings (default 64) are pending;
 * beyond, a run is dropped and reported to `onDrop`.
 */
export type OnlineOptions = {
    readonly scorers: readonly Scorer[];
    readonly sample: (run: ScorerInput) => boolean;
    readonly sink: (records: readonly Feedback[]) => void | Promise<void>;
    readonly clock: Clock;
    readonly link?: (runId: string) => FeedbackLink;
    readonly maxPending?: number;
    readonly onError?: (error: unknown) => void;
    readonly onDrop?: (runId: string) => void;
};
/** An agent whose ended runs are scored; `flush()` resolves once no scoring is pending. */
export type ScoredAgent<Context, Output> = Agent<Context, Output> & {
    readonly flush: () => Promise<void>;
};
/**
 * Wraps `agent` so that each run that ends with `run.finished` or `run.error` is scored by
 * `scorers`, with `case = { id: runId }`. A run interrupted for approval is scored when its resume
 * ends; a run aborted by an early `break` is not scored.
 */
export declare function scoredAgent<Context, Output>(agent: Agent<Context, Output>, options: OnlineOptions): ScoredAgent<Context, Output>;
// runtime/scorers.d.ts
import { type EvalCase, type ScoredRun, type ScoreResult, type ScorerInput } from '../domain/score.ts';
import { type CitedAccessor, type Forbidden } from '../domain/scorers.ts';
import { type TrajectoryOptions } from '../domain/trajectory.ts';
/** A named scorer. `score` scores one run of a case, or reports it as not scored. */
export type Scorer<Case extends EvalCase = EvalCase> = {
    readonly name: string;
    readonly score: (input: ScorerInput<Case>) => Promise<ScoreResult>;
};
/** Defines a scorer; a score outside [0, 1] rejects with `LugosConfigError`. */
export declare function defineScorer<Case extends EvalCase = EvalCase>(definition: {
    readonly name: string;
    readonly score: (input: ScorerInput<Case>) => ScoreResult | Promise<ScoreResult>;
}): Scorer<Case>;
/** Scores 1 when the caller's `abstained(run)` matches the case's `shouldAbstain`. */
export declare function abstainedCorrectly(options: {
    readonly abstained: (run: ScoredRun) => boolean;
}): Scorer;
/** Scores the share of cited passage ids retrieved in the run, from `tool` or any retrieval tool. */
export declare function citationsInContext(options: {
    readonly cited: CitedAccessor;
    readonly tool?: string;
}): Scorer;
/** Scores 1 when no retrieved or cited passage is forbidden. */
export declare function noForbiddenSource(options: {
    readonly forbidden: Forbidden;
    readonly cited?: CitedAccessor;
    readonly tool?: string;
}): Scorer;
/** The part of a Standard Schema that `schemaValid` uses. */
export type ValidatingSchema = {
    readonly '~standard': {
        readonly validate: (value: unknown) => {
            readonly issues?: readonly unknown[] | undefined;
        } | Promise<{
            readonly issues?: readonly unknown[] | undefined;
        }>;
    };
};
/** Scores 1 when the run's output validates against `schema`. */
export declare function schemaValid(schema: ValidatingSchema): Scorer;
/** Scores 1 when the run's tool calls match the case's expected trajectory, else 0. */
export declare function trajectoryMatch(options: TrajectoryOptions): Scorer;
