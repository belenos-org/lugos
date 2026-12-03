---
"@lugos/evals": minor
---

Online scoring (M11, ADR 0014, section 9): `scoredAgent(agent, { scorers, sample, sink, clock, link?, maxPending?, onError?, onDrop? })` scores a sample of a production agent's ended runs without the run's stream awaiting the scoring. Results reach the caller's `sink` as feedback records; failures go to `onError`, a full queue drops runs through `onDrop`, and `flush()` waits for the pending scorings. lugos starts no timer and chooses no sampling rate.

Fixes from the independent judgment: a run whose stream is iterated and whose `result` is then read is scored once, not twice; the sign test stays exact past 1,074 discordant cases; `compareReports` refuses a non-integer or non-positive `resamples` and a `level` outside (0, 1); `judgeScorer` refuses label scores outside [0, 1] before any model call; `feedbackFrom` copies only the three link ids; `caseFromRun` refuses a record with no user input.
