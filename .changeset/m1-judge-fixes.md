---
'@lugos/core': patch
---

A model call that fails after it was sent is now charged (reported usage, else its worst case marked `estimated`), with its `usage` event before `run.error`. An abort during a model stream ends the run at once even when the model ignores its signal.
