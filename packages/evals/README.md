# @lugos/evals

> **Status: pre-alpha, not published.** Milestone M2 is in progress: deterministic scorers and golden-set reports.

## Purpose

`@lugos/evals` scores agent runs with deterministic scorers (abstention, citations, forbidden sources, schema validity, cost) and runs golden sets into JSON reports. A scorer reads a run's events and its `RunResult`. It returns a score in [0, 1], or reports the run as *not scored* when it cannot judge it; a run that is not scored is counted apart, never as 0.

Scorers read retrieved passages from `tool.result` events through the citation shape `{ abstain, passages: [{ id, documentId, content, similarity, source }] }`, so the package does not depend on any retrieval package. An edited tool result `{ editedInput, output }` is unwrapped. A truncated result `{ truncated: true, … }` may hide a passage, so `citationsInContext` and `noForbiddenSource` do not score that run.

## Install

Not published yet. Once it is published:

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
  costUnder,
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
      prices: { 'fake:answerer': { currency: 'EUR', inputPerMillion: 0.2, outputPerMillion: 0.6 } },
    }).run(testCase.question),
  scorers: [
    abstainedCorrectly({ abstained: ({ result }) => result.output === 'I do not know.' }),
    citationsInContext({ cited, tool: 'search' }),
    costUnder({ amount: 0.001, currency: 'EUR' }),
  ],
})

console.log(report.scorers)
// {
//   abstainedCorrectly: { mean: 1, scored: 2, notScored: 0 },
//   citationsInContext: { mean: 1, scored: 1, notScored: 1 },   (q2 cites nothing)
//   costUnder: { mean: 1, scored: 2, notScored: 0 },
// }
```

## API surface

| Export | What it does |
|---|---|
| `defineScorer({ name, score })` | Defines a scorer. `score(input)` receives `{ case, events, result }` and returns, or resolves to, a `ScoreResult`. A score outside [0, 1] rejects with `LugosConfigError`. |
| `abstainedCorrectly({ abstained })` | 1 when the caller's `abstained(run)` matches the case's `shouldAbstain`, else 0. An unlabelled case is not scored. |
| `citationsInContext({ cited, tool? })` | The share of distinct passage ids returned by `cited(result)` that were retrieved in the run. No citation, or a truncated retrieval result, is not scored. |
| `noForbiddenSource({ forbidden, cited?, tool? })` | 1 when no retrieved passage, and no cited id, is forbidden, else 0. `forbidden` is a list of passage ids or a predicate on a `Passage`. A truncated retrieval result is not scored. |
| `schemaValid(schema)` | 1 when the run's output validates against a Standard Schema, else 0. |
| `costUnder(limit)` | 1 when the run's `cost` is within the `Money` limit, else 0. A run without cost is not scored; another currency throws `LugosConfigError`. |
| `runGoldenSet({ cases, run, scorers })` | Runs the cases one after another, folds each run's `RunResult` from its events, scores it and returns a JSON `GoldenSetReport`: `cases`, per scorer the `mean` over scored cases (`null` when none) with `scored` and `notScored` counts, and per-case `results`. Duplicate case ids or scorer names throw `LugosConfigError`. |

Types: `Scorer`, `ScoreResult` (`{ score }` or `{ notScored: reason }`), `ScorerInput`, `ScoredRun`, `EvalCase` (`{ id, shouldAbstain? }`), `Passage`, `CitedAccessor`, `Forbidden`, `ValidatingSchema`, `GoldenSet`, `GoldenSetReport`, `ScorerSummary`, `CaseScores`.

Without `tool`, every tool result with the citation shape counts as retrieval, and any truncated tool result makes the citation scorers return not scored. Name the retrieval tool to read only its results.

## Non-goals

- No LLM judges, JSONL datasets, Markdown reports or CI thresholds yet.
- No network call of its own: runs and models are the caller's.
- No default provider, no network call of its own and no telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
