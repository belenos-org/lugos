# M11 — first tests observed red on 0.9.0 (FR-EVL24)

Each capability's first acceptance test was written before its code and run on the 0.9.0 code of
`@lugos/evals` and `@lugos/otel`. On 0.9.0 every one fails at import, because the exports it
uses do not exist. Each was then run against stubs with the final signatures, so that it fails on
its own assertion before any behaviour was written. The same record is in the notes of Beads tasks
`lugos-5j4.2` to `lugos-5j4.7`, written before the code.

| Capability | Criterion | First test | Missing on 0.9.0 | First failing assertion with stubs |
|---|---|---|---|---|
| Cases from runs | FR-EVL1 | `packages/evals/test/acceptance/cases-from-runs.test.ts` | `caseFromRun` | `toStrictEqual` on the recorded case |
| Trajectories | FR-EVL6 | `packages/evals/test/acceptance/trajectory.test.ts` | `trajectoryMatch` | `toStrictEqual` on row 1's score |
| Judges | FR-EVL7 | `packages/evals/test/acceptance/judges.test.ts` | `judgeScorer` | `toStrictEqual` on the judge's score |
| Trials | FR-EVL13 | `packages/evals/test/acceptance/trials.test.ts` | `defineSummaryScorer` | `toEqual` on the runs of 5 trials |
| Feedback | FR-EVL11 | `packages/evals/test/acceptance/feedback.test.ts` | `feedbackFrom` | `toStrictEqual` on the records |
| Comparison | FR-EVL16 | `packages/evals/test/acceptance/comparison.test.ts` | `compareReports` | `toBe` on the pair count |
| Online scoring | FR-EVL17 | `packages/evals/test/acceptance/online.test.ts` | `scoredAgent` | `toBe` on the pending flush |
| Heuristics | FR-EVL22 | `packages/evals/test/acceptance/heuristics.test.ts` | `exactMatch` | `toBe` on the exact match |
| Summaries | FR-EVL23 | `packages/evals/test/acceptance/trials.test.ts` | `defineSummaryScorer` | `toEqual` on `report.summaries` |

FR-EVL0 is a guard against regression: its literals were captured from 0.9.0, so it passes there
by design. FR-EVL12 (`evaluationEvent`, `packages/otel/test/acceptance/evaluation-event.test.ts`)
was observed red the same way, as were FR-EVL2 to FR-EVL5, FR-EVL8 to FR-EVL10, FR-EVL14,
FR-EVL15 and FR-EVL18 to FR-EVL21, except FR-EVL20, which asserts an absence and passed on the
stub by construction.
