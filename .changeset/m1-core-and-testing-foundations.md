---
'@lugos/core': minor
'@lugos/testing': minor
---

First M1 API. `@lugos/core` exports `defineAgent`, the run handle, the 11 `AgentEvent` variants, the ports (`ModelPort`, `EmbeddingPort`, `TranscriptionPort`, `Clock`, `IdGen`, `Tool`, `Middleware`) and the value types. A run streams text and ends with one terminal event. `@lugos/testing` exports `recordReplay` and, from `@lugos/testing/deny-network`, `denyNetwork`.
