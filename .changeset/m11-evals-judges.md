---
"@lugos/evals": minor
---

Judge scorers (M11, ADR 0014, section 5).

- `judgeScorer({ name, model, rubric, budget, scale, clock?, ids?, trajectory? })` grades a run with a judge agent on the caller's model. The rubric is the only system text and the judged material goes only in the user message. The judge answers `{ reasoning, score }` or `{ reasoning, label }` in a schema lugos fixes; the result carries the score, `explanation`, `label` and the judge's `usage`. An invalid reply is not scored with code `output_invalid`, any other failed judge run with `judge_failed`.
- `pairwiseJudge(...)` returns `compare({ input, baseline, candidate })`, run in both orders; a verdict counts only when both agree. `pairwiseScorer(compare, baselineOf)` scores candidate 1, tie 0.5 and baseline 0.
- `agreement(pairs)` gives the observed agreement and Cohen's kappa between judge and human labels.
