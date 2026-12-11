# @lugos/evals

> **Status: pre-alpha. Version 0.9.0 is on npm; this repository's code is ahead of it.** Milestones M2 and M4: deterministic scorers, golden-set reports, JSONL datasets, Markdown reports and CI thresholds. M20: a case's input may hold images and PDFs, which judges see as placeholders.

**Guide:** [Measuring an agent](https://github.com/belenos-org/lugos/blob/main/docs/guides/evals.md), a task-oriented walk-through with a complete program.

**Usage tests:** [packages/evals/test/usage/](https://github.com/belenos-org/lugos/tree/main/typescript/packages/evals/test/usage), one complete offline program per task (run a golden set, read cases from JSONL, write a scorer, score abstention, citations, forbidden sources and structured output, render a report, gate CI on thresholds).

## Purpose

`@lugos/evals` scores agent runs with deterministic scorers (abstention, citations, forbidden sources, schema validity) and runs golden sets into JSON reports. A scorer reads a run's events and its `RunResult`. It returns a score in [0, 1], or reports the run as *not scored* when it cannot judge it; a run that is not scored is counted apart, never as 0.

Datasets are JSONL text that the application versions with its code and reads itself: `readCases` parses the text and touches no file system. `formatReport` renders a report as deterministic Markdown, and `checkThresholds` checks each scorer's mean against a minimum and returns values: failing a CI job on them is the caller's script.

Scorers read retrieved passages from `tool.result` events through the citation shape `{ abstain, passages: [{ id, documentId, content, similarity, source }] }`, so the package does not depend on any retrieval package. An edited tool result `{ editedInput, output }` is unwrapped. A truncated result `{ truncated: true, … }` may hide a passage, so `citationsInContext` and `noForbiddenSource` do not score that run. Passages are read from results of kind `value` only: a tool that returns tool content (`toolContent` in `@lugos/core`) contributes no passage.

## Install

Version 0.9.0 is on npm:

```sh
bun add @lugos/evals
```

## Minimal example

A golden set of two questions, run offline with a scripted model from `@lugos/testing`:

```ts runnable
import { defineAgent, type RunResult, type Tool } from '@lugos/core'
import {
  abstainedCorrectly,
  citationsInContext,
  defineScorer,
  type EvalCase,
  runGoldenSet,
} from '@lugos/evals'
import { fakeModel } from '@lugos/testing'

// A retrieval tool whose result has the citation shape.
const search: Tool = {
  name: 'search',
  description: 'Search the published articles.',
  inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  effect: 'read',
  execute: () => ({
    abstain: false,
    passages: [
      { id: 'tides#0', documentId: 'tides', content: 'Tides follow the Moon.', similarity: 0.82, source: { title: 'Tides' } },
    ],
  }),
}

type Question = EvalCase & { readonly question: string; readonly reply: string }
const cases: readonly Question[] = [
  { id: 'q1', question: 'What drives the tides?', reply: 'The Moon [tides#0].', shouldAbstain: false },
  { id: 'q2', question: 'Who won the 1998 final?', reply: 'I do not know.', shouldAbstain: true },
]

// The application decides what a citation looks like: here, `[id]` in the answer's text.
const cited = (result: RunResult): readonly string[] =>
  typeof result.output === 'string'
    ? [...result.output.matchAll(/\[([^\]]+)\]/g)].map((match) => match[1] ?? '')
    : []

const report = await runGoldenSet({
  cases,
  // Each case gets a fresh agent; the scripted model keeps the run offline and deterministic.
  run: (testCase) =>
    defineAgent({
      name: 'answerer',
      model: fakeModel(
        [
          [
            { type: 'tool-call', callId: 'call-1', name: 'search', input: JSON.stringify({ query: testCase.question }) },
            { type: 'finish', finishReason: { unified: 'tool-calls' }, usage: { inputTokens: 20, outputTokens: 5 } },
          ],
          [
            { type: 'text-delta', delta: testCase.reply },
            { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: 40, outputTokens: 8 } },
          ],
        ],
        { id: 'fake:answerer' },
      ),
      tools: [search],
      budget: { maxSteps: 4 },
    }).run(testCase.question),
  scorers: [
    abstainedCorrectly({ abstained: ({ result }) => result.output === 'I do not know.' }),
    citationsInContext({ cited, tool: 'search' }),
    // A limit of the caller's own, here on output tokens: lugos computes no money.
    defineScorer({
      name: 'outputUnder',
      score: ({ result }) => ({ score: result.usage.outputTokens <= 50 ? 1 : 0 }),
    }),
  ],
})

console.log(report.scorers)
// {
//   abstainedCorrectly: { mean: 1, scored: 2, notScored: 0 },
//   citationsInContext: { mean: 1, scored: 1, notScored: 1 },   (q2 cites nothing)
//   outputUnder: { mean: 1, scored: 2, notScored: 0 },
// }
```

## Datasets, Markdown reports and thresholds

```ts runnable
import { checkThresholds, defineScorer, formatReport, readCases, runGoldenSet } from '@lugos/evals'

// In an application: `await readFile('golden-set.jsonl', 'utf8')`. One JSON object per line.
const cases = readCases('{"id":"q1","shouldAbstain":false}\n{"id":"q2"}\n')

const report = await runGoldenSet({
  cases,
  // A hand-built run: started, then finished with an answer.
  run: (testCase) => [
    { type: 'run.started', runId: `run-${testCase.id}`, agent: 'answerer' },
    { type: 'run.finished', stopReason: 'end', output: 'An answer.' },
  ],
  scorers: [
    defineScorer({
      name: 'answered',
      score: ({ case: testCase, result }) =>
        testCase.shouldAbstain === undefined
          ? { notScored: 'no label' }
          : { score: result.output === undefined ? 0 : 1 },
    }),
  ],
})

console.log(formatReport(report))
// # Golden-set report … | answered | 1.000 | 1 | 1 | … | q2 | not scored |

// A CI script fails the job on any check that did not pass.
const failed = checkThresholds(report, { answered: 0.9 }).filter((check) => !check.passed)
if (failed.length > 0) throw new Error(`below threshold: ${failed.map((check) => check.scorer).join(', ')}`)
```

## API surface

| Export | What it does |
|---|---|
| `defineScorer({ name, score })` | Defines a scorer. `score(input)` receives `{ case, events, result }` and returns, or resolves to, a `ScoreResult`. A score outside [0, 1] rejects with `LugosConfigError`. |
| `abstainedCorrectly({ abstained })` | 1 when the caller's `abstained(run)` matches the case's `shouldAbstain`, else 0. An unlabelled case is not scored. |
| `citationsInContext({ cited, tool? })` | The share of distinct passage ids returned by `cited(result)` that were retrieved in the run. No citation, or a truncated retrieval result, is not scored. |
| `noForbiddenSource({ forbidden, cited?, tool? })` | 1 when no retrieved passage, and no cited id, is forbidden, else 0. `forbidden` is a list of passage ids or a predicate on a `Passage`; cited ids are checked only against a list, since a predicate needs a retrieved `Passage`, so a predicate with `cited` throws `LugosConfigError`. A truncated retrieval result is not scored. |
| `schemaValid(schema)` | 1 when the run's output validates against a Standard Schema, else 0. |
| `runGoldenSet({ cases, run, scorers, summaryScorers?, trials?, passAt?, concurrency?, runIds? })` | Runs each case, folds each run's `RunResult` from its events, scores it and returns a JSON `GoldenSetReport`: `cases`, per scorer the `mean` over scored cases (`null` when none) with `scored` and `notScored` counts, and per-case `results`. `run(case, trial)` gives a run's events. `trials` (default 1) runs each case that many times: each case then gets `trials` and per-scorer `stats` (`n` scored trials, `passes` at a score ≥ `passAt`, default 1, `mean`, sample `variance`, `flaky`), and its score is its trial mean. Passing `trials` or `passAt` adds `suite` per scorer: the mean of case means, its `standardError`, a 95 % Wilson interval (one trial only), and `passAtK` and `passHatK` indexed k − 1. `concurrency` (default 1) bounds the runs and scorings in flight; the report is the same for every value, but concurrent runs must not share one scripted model. `runIds` copies each run's id. A scorer that throws an `Error` gives that run `{ notScored, code: 'scorer_failed' }`; a `LugosConfigError` or a run whose events throw rejects the report once the runs in flight settle. Duplicate case ids, names shared by scorers and summary scorers, and invalid options throw `LugosConfigError` before any run. |
| `readCases(text)` | Reads JSONL text: one JSON object per line, in file order; blank lines are skipped. A line that is not a JSON object, has no string `id`, has a non-boolean `shouldAbstain`, has an `expected` that is not `{ output?, trajectory? }` or repeats an `id` throws `LugosConfigError` naming its line (from 1). Returns `JsonCase`s: an `EvalCase` with the line's other fields as `unknown`, for the caller to check. |
| `formatCases(cases)` | Writes cases as JSONL, one per line, which `readCases` reads back deep-equal. The caller writes the file. |
| `caseFromRun({ id, input, events })` or `caseFromRun({ record, id? })` | Turns a run that ended with stop reason `end` into a `RunCase`: its input, `expected.output` and `expected.trajectory`, the tool calls the model asked for in order, denied ones included. Arguments that are not JSON stay `{ name, raw }`. From a durable `RunRecord`, the input is the run's own (`state.conversation.input` for a conversation run), the id defaults to `runId`, and the system message is never copied. Any other end, no `run.finished`, an empty input or a record not yet ended throws `LugosConfigError` naming why. `RunCase.input` is a `RunInput`: a text-only input stays its text, and an input with image or file parts keeps its parts, inline bytes and URLs included, so a dataset written from it holds them too. |
| `trajectoryMatch({ order, args?, tools? })` | 1 when the run's tool calls match `case.expected.trajectory`, else 0. Calls are multisets, matched by a maximum bipartite matching. `order`: `same` (same calls, same order), `anyOrder` (the same calls), `includes` (every expected call, extras allowed) or `onlyExpected` (no call beyond the expected ones). `args`: `exact` (default), `ignore` or `partial` (expected object keys only, recursively; arrays and scalars exact). `tools` overrides the mode per tool name, with a mode or a comparator `(actual, expected) => boolean`. A `raw` entry matches only the same `raw` text. A case without an expected trajectory is not scored, with code `not_applicable`; an empty one is scored. |
| `formatReport(report)` | Renders a `GoldenSetReport` as Markdown: the case count, scorers sorted by name (code-unit order) with their mean to three decimals (`no scored case` when none) and their scored and not-scored counts, then one row per case in the report's order, each score to three decimals or `not scored`, then, when the report has summaries, one row per summary scorer. No date, no environment value: the same report gives the same bytes. |
| `checkThresholds(report, { [scorer]: minimum })` | Returns one `ThresholdCheck` per threshold, sorted by scorer name: `{ scorer, mean, minimum, passed }`, `passed` when the mean reaches the minimum. Not-scored cases never count as 0; a scorer with no scored case fails with `mean: null` and `reason: 'no scored case'`. Summary scorers are checked like scorers, their score as the mean. A threshold naming a scorer the report lacks throws `LugosConfigError`. |
| `judgeScorer({ name, model, rubric, budget, scale, clock?, ids?, trajectory? })` | A scorer that asks a judge agent, built with `defineAgent` on the caller's model, to grade the run. The rubric is the only system text; the case `input`, the actual output, `expected.output` and, with `trajectory: true`, the tool calls go only in the user message, as one JSON document of data. `toolChoice` is `'none'`. The judge answers `{ reasoning, score }` (`scale: { kind: 'score' }`, a number in [0, 1]) or `{ reasoning, label }` (`scale: { kind: 'labels', labels: { [label]: score } }`). An input with image or file parts reaches the judge as text: each text part as it is, each media part as `[image image/png]` or `[file application/pdf report.pdf]`, never its bytes or URL, so the judge does not see the image itself. The result carries the score, `explanation` (the reasoning), `label` and the judge's `usage`. A reply that is not JSON or outside the schema is not scored with code `output_invalid`; any other failed judge run (budget, step limit, model error) with `judge_failed`. Never 0. A label scored outside [0, 1] throws `LugosConfigError` when the scorer is built, before any model call. |
| `pairwiseJudge({ name, model, rubric, budget, clock?, ids? })` | Returns `compare({ input, baseline, candidate })`. It runs the judge twice, baseline first then candidate first, and resolves to `{ verdict, raw }`: the verdict (`'baseline'`, `'candidate'` or `'tie'`) when both orders agree, else `'tie'`; `raw` holds both verdicts mapped back. A failed order gives `{ notScored, code }`. |
| `pairwiseScorer(compare, baselineOf)` | A scorer named `pairwise` that compares the run's output with `baselineOf(case)`: candidate 1, tie 0.5, baseline 0, with the verdict as `label`. A case without a baseline is not scored, with code `not_applicable`. |
| `agreement(pairs)` | For `{ id, judge, human }` label pairs: the observed `agreement` and Cohen's `kappa`, `null` when chance agreement is 1. A repeated id, or no pair, throws `LugosConfigError`. Mapping scores to labels is the caller's. |
| `compareReports(base, candidate, { random?, resamples?, level? })` | Pairs the cases of two reports by id and their scorers by name, using the case scores (the trial means with trials). Per scorer: `pairs` (cases scored in both), `meanDifference` (candidate − base), the `improved` and `regressed` case ids, and `signTestP`, the exact two-sided sign test on those cases (ties dropped; 1 when none). With the caller's `random` (values in [0, 1), else `LugosConfigError`) and `resamples`, also a bootstrap `interval` of the mean difference at `level` (default 0.95, nearest rank); the same random sequence gives the same interval. Case ids and scorer names found in one report only are listed in `unpaired`. `resamples` other than a positive integer, or a `level` outside (0, 1), throws `LugosConfigError`. |
| `formatComparison(comparison)` | Renders a comparison as Markdown: one row per scorer, sorted by name, then the unpaired ids. The same comparison gives the same bytes. |
| `feedbackFrom({ runId, scores, clock, link? })` | One `Feedback` record per scorer of a run, sorted by name: `{ runId, name, at, label?, explanation? }` with `value`, or `error` and `reason`, with `at` from the caller's clock and the caller's `link` ids (`traceId`, `spanId`, `responseId`), since lugos holds none. A not-scored result gives its code (`not_applicable` when it has none) and its reason, never `value: 0`. `@lugos/otel`'s `evaluationEvent` turns a record into the OpenTelemetry evaluation event. |
| `formatFeedback(records)` | Writes records as JSONL, one per line; the caller writes the file. |
| `scoredAgent(agent, { scorers, sample, sink, clock, link?, maxPending?, onError?, onDrop? })` | Wraps an agent, as the traced agent does: its runs re-yield every event unchanged and behave like any run handle. When a run ends with `run.finished` or `run.error`, `sample(run)` chooses whether to score it (no default rate); the scoring starts without being awaited, with `case = { id: runId }`, and its `Feedback` records go to `sink`, timed by `clock` and linked by `link(runId)`. A run interrupted for approval is scored once its resume ends; a run aborted by an early `break` is not scored. At most `maxPending` scorings (default 64) are pending; beyond, the run is dropped and `onDrop(runId)` called. Failures of `sample`, a scorer, `sink` or `onDrop` go to `onError`; a throwing `onError` is ignored. `flush()` resolves once nothing is pending. |
| `defineSummaryScorer({ name, score })` | A scorer over the whole golden set: `score(runs)` receives every run, in case then trial order, with its case, events, result and scores, and its result goes to `report.summaries`. |
| `exactMatch()`, `includes()`, `jsonMatch({ ignore? })`, `regexMatch()` | Compare the run's output with `case.expected.output`: equal as JSON (key order free); containing the expected text; equal as JSON once the `ignore` keys are removed at any depth, the output parsed when it is JSON text; matching the expected text as a regular expression. JSON values compare as JSON text. 1 or 0; a case without an expected output is not scored, with code `not_applicable`. |
| `embeddingSimilarity({ embedder })` | The cosine similarity of the output and expected texts on the caller's `EmbeddingPort`, floored at 0. A zero vector, or a case without an expected output, is not scored. |

Types: `Scorer`, `ScoreResult` (`{ score }` or `{ notScored: reason, code? }`, both with optional `explanation`, `label` and `usage`), `NotScoredCode` (`not_applicable`, `output_invalid`, `judge_failed` or `scorer_failed`), `ScorerInput`, `ScoredRun`, `EvalCase` (`{ id, shouldAbstain?, expected? }`), `Expected` (`{ output?, trajectory? }`), `TrajectoryEntry` (`{ name, input }` or `{ name, raw }`), `RunCase`, `RunSource`, `TrajectoryOptions`, `TrajectoryOrder`, `ArgsMode`, `ArgsRule`, `JudgeOptions`, `JudgeScale`, `PairwiseCompare`, `PairwiseResult`, `PairwiseVerdict`, `LabelPair`, `Agreement`, `TrialScores`, `TrialStats`, `SuiteStats`, `SummaryScorer`, `SummaryInput`, `Feedback`, `FeedbackLink`, `OnlineOptions`, `ScoredAgent`, `ReportComparison`, `ScorerComparison`, `Unpaired`, `CompareOptions`, `Passage`, `CitedAccessor`, `Forbidden`, `ValidatingSchema`, `GoldenSet`, `GoldenSetReport`, `ScorerSummary`, `CaseScores`, `JsonCase`, `ThresholdCheck`.

A scorer that throws an `Error` gives `scorer_failed` in both modes. A thrown value that is not an `Error` is a programming error: `runGoldenSet` rejects, while online scoring, which must never fail the application, records `scorer_failed` and reports the value to `onError`.

Online scoring is off the run's stream, not off its thread: the stream never awaits a scoring, but a scorer's synchronous work runs on the application's thread before the consumer resumes, since lugos starts no timer to defer it. Keep online scorers cheap, or make them asynchronous.

A judge reads the run's output, and that output can try to instruct it: prompt injection into a judge cannot be fully prevented. The judged material travels only as data in the user message, which limits it. For a CI gate, prefer a pairwise judge, which must agree in both orders, or a judge that compares with `expected.output`, and check a judge against human labels with `agreement` before trusting it.

Without `tool`, every tool result with the citation shape counts as retrieval, and any truncated tool result makes the citation scorers return not scored. Name the retrieval tool to read only its results.

## Non-goals

- No default judge: the judge's model, rubric, budget and scale are the caller's, and lugos ships no rubric.
- No file reading: the caller reads the dataset and writes the report.
- No network call of its own: runs and models are the caller's.
- No default provider, no network call of its own and no telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
