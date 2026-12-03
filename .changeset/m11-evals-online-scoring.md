---
"@lugos/evals": minor
---

Online scoring (M11, ADR 0014, section 9): `scoredAgent(agent, { scorers, sample, sink, clock, link?, maxPending?, onError?, onDrop? })` scores a sample of a production agent's ended runs without the run's stream awaiting the scoring. Results reach the caller's `sink` as feedback records; failures go to `onError`, a full queue drops runs through `onDrop`, and `flush()` waits for the pending scorings. lugos starts no timer and chooses no sampling rate.
