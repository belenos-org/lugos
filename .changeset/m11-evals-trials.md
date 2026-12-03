---
"@lugos/evals": minor
---

Trials, concurrency, heuristic and summary scorers (M11, ADR 0014, sections 7 and 10).

- `runGoldenSet` takes `trials`, `passAt`, `concurrency` and `runIds`. With trials, each case gets its trial scores and per-scorer statistics, and the report a `suite` with the standard error, a Wilson interval (one trial only), pass@k and pass^k. The report is the same for every `concurrency`. `run` receives the trial index as its second argument.
- `defineSummaryScorer` adds scores over the whole set to `report.summaries`; `formatReport` and `checkThresholds` read them.
- New heuristic scorers against `case.expected.output`: `exactMatch`, `includes`, `jsonMatch({ ignore })`, `regexMatch` and `embeddingSimilarity({ embedder })`.

**Behaviour change:** a scorer that throws an `Error` no longer rejects the report: that run is not scored, with code `scorer_failed` and the error's message as the reason. A `LugosConfigError`, such as a score outside [0, 1], still rejects it.
