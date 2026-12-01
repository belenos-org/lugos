---
'@lugos/elysia': minor
---
Durable runs: with a desk created with `runs`, a resume runs under the desk's `durable` save port. A resend after the process died recovers the run once its lease expires; 409 now means a live lease or an ended run. Interrupts saved but never recorded are recorded again through `actor` and `assign`. Unknown-outcome requests (`outcome_unknown`) take the approval payloads, and an `input` gets 400 before anything is written. A pending one is listed again with its kind. New runs become durable when `start` returns `durable: desk.durableRun()`.
