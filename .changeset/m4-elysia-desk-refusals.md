---
'@lugos/elysia': patch
---
A resume now stops with 400 or 403 when the approval desk refuses an answer as `invalid` or `forbidden` while writing it, instead of going on. An `expired` outcome still resumes the request as denied with the reason `expired`.
