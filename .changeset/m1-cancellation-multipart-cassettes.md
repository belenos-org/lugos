---
'@lugos/core': minor
'@lugos/testing': minor
---

`@lugos/core` honours `AbortSignal`: an abort before the run, during a model stream or during tools ends the run with `aborted` at once, discards late tool results, and charges a model call that was sent. Model failures end with one `run.error`. `@lugos/testing` matches multipart cassettes field by field regardless of the boundary and stores file parts as size and digest only; `Cassette.request.body` is now `CassetteBody`.
