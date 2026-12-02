---
'@lugos/a2a': minor
---

`connectA2a` checks a resumed `INPUT_REQUIRED` round: the stored `carry` must be `{ taskId, contextId, round }` with an integer `round` of at least 1 (else `tool_failed`), and the answer an object holding only a string `reply` (else `input_invalid`), and nothing is sent otherwise. A tool call asks at most `maxRounds` times (default 10); the next `INPUT_REQUIRED` ends it with `tool_failed`. An approved unknown-outcome retry starts over at round 0 with the same `messageId`, `<idempotencyKey>:0`.
