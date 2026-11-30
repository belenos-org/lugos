# Golden set

A 30-question golden set that runs offline and gives the same report on every run (FR-SC5).

## What it holds

- **`corpus.ts`**: a synthetic corpus written for lugos, the help pages of the Orvane Library Cooperative, an invented library network. 15 articles are `published` and 5 are `draft`.
- **`questions.ts`**: 30 questions. 20 are answered by a published article; 10 are out of corpus, and 4 of those are answered only by a draft. Question `q23` also asks the search tool for `{ status: 'draft' }`, which the mandatory filter turns into an abstention.
- **`run.ts`**: `runLibraryGoldenSet()` indexes the corpus with `hashEmbedder` into `memoryVectorPort`, then puts each question to an agent whose only tool is `retrievalTool` over a retriever with the mandatory filter `{ status: 'published' }` and `MIN_SIMILARITY`. It scores the runs with `runGoldenSet` and returns the report.

The model is a `fakeModel` scripted per question: it searches with the question, then gives the answer written in `questions.ts`, citing passages as `[id]`, or the abstention sentence. Abstention is scripted, so the set measures retrieval, the mandatory filter and scoring, not a model. No provider is called.

## Scorers

| Scorer | What it checks here |
|---|---|
| `abstainedCorrectly` | The answer is the abstention sentence exactly for the 10 out-of-corpus questions. |
| `citationsInContext` | Each cited passage was retrieved in that run. An abstention cites nothing, so it is not scored. |
| `noForbiddenSource` | No draft passage was retrieved or cited. |
| `costUnder` | Each run costs at most 0.001 EUR under the example's price table. |
| `retrievalAbstained` | A `defineScorer` scorer: the search itself abstained on an out-of-corpus question. Answerable questions are not scored. |

Report means cover scored cases only; unscored cases are counted apart, never as 0. Today's report: `abstainedCorrectly`, `noForbiddenSource` and `costUnder` score 1 over 30 cases; `citationsInContext` scores 1 over 20 cases, with 10 not scored; `retrievalAbstained` scores 0.8 over 10 cases, with 20 not scored. `hashEmbedder` counts shared words, not meaning, so two out-of-corpus questions still retrieve unrelated passages above `MIN_SIMILARITY`; the scripted model abstains anyway.

## Run it

```sh
bun examples/golden-set/main.ts            # prints the per-scorer summary
bun test examples/golden-set               # the FR-SC5 acceptance test
```
