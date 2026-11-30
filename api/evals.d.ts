// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// domain/dataset.d.ts
import type { EvalCase } from './score.ts';
/** A case read from JSONL: an `EvalCase` with whatever other fields its line holds. */
export type JsonCase = EvalCase & {
    readonly [field: string]: unknown;
};
/**
 * Reads one JSON object per line, in file order; blank lines are skipped. A line that is not a
 * JSON object, has no string `id`, has a non-boolean `shouldAbstain` or repeats an `id` throws
 * `LugosConfigError` naming its line (counted from 1).
 */
export declare function readCases(text: string): readonly JsonCase[];
// domain/markdown.d.ts
import { type GoldenSetReport } from './report.ts';
/**
 * Renders `report` as Markdown: the case count, one row per scorer with its mean (three
 * decimals, `no scored case` when none), scored and not-scored counts, then one row per case.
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
    readonly scores: {
        readonly [scorer: string]: ScoreResult;
    };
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
import type { AgentEvent, RunResult } from '@lugos/core';
/** A score in [0, 1], or the reason why the run was not scored. Not scored is never 0. */
export type ScoreResult = {
    readonly score: number;
} | {
    readonly notScored: string;
};
/** One case of a golden set. `shouldAbstain` labels the expected abstention, if known. */
export type EvalCase = {
    readonly id: string;
    readonly shouldAbstain?: boolean;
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
// index.d.ts
export type { JsonCase } from './domain/dataset.ts';
export { readCases } from './domain/dataset.ts';
export { formatReport } from './domain/markdown.ts';
export type { Passage } from './domain/passages.ts';
export type { CaseScores, GoldenSetReport, ScorerSummary } from './domain/report.ts';
export type { EvalCase, ScoredRun, ScoreResult, ScorerInput } from './domain/score.ts';
export type { CitedAccessor, Forbidden } from './domain/scorers.ts';
export type { ThresholdCheck } from './domain/thresholds.ts';
export { checkThresholds } from './domain/thresholds.ts';
export type { GoldenSet } from './runtime/golden-set.ts';
export { runGoldenSet } from './runtime/golden-set.ts';
export type { Scorer, ValidatingSchema } from './runtime/scorers.ts';
export { abstainedCorrectly, citationsInContext, defineScorer, noForbiddenSource, schemaValid, } from './runtime/scorers.ts';
// runtime/golden-set.d.ts
import type { AgentEvent } from '@lugos/core';
import { type GoldenSetReport } from '../domain/report.ts';
import type { EvalCase } from '../domain/score.ts';
import type { Scorer } from './scorers.ts';
/** A golden set: its cases, how to run one (for example `agent.run(...)`), and its scorers. */
export type GoldenSet<Case extends EvalCase> = {
    readonly cases: readonly Case[];
    readonly run: (testCase: Case) => AsyncIterable<AgentEvent> | Iterable<AgentEvent>;
    readonly scorers: readonly Scorer<Case>[];
};
/**
 * Runs each case, collects its events, folds its `RunResult` from them, and scores it with
 * every scorer. Cases run one after another, so a deterministic run gives the same report.
 */
export declare function runGoldenSet<Case extends EvalCase>(set: GoldenSet<Case>): Promise<GoldenSetReport>;
// runtime/scorers.d.ts
import { type EvalCase, type ScoredRun, type ScoreResult, type ScorerInput } from '../domain/score.ts';
import { type CitedAccessor, type Forbidden } from '../domain/scorers.ts';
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
