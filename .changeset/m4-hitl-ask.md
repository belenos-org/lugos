---
'@lugos/hitl': minor
---
Add `askTool` (MCP 2026-07-28 form elicitation) and `checkElicitation`. The desk records elicitation requests with `asker` (assigned to the asker alone; `LugosConfigError` without it) and stores `elicitation`, `content` and `action`. `answer` returns `{ kind: 'forbidden' }` for a non-assignee and `{ kind: 'invalid' }` for an answer that does not fit its request, writing nothing; declined and cancelled answers keep MCP's `action` with reason `declined` or `cancelled`. `resumeOptions` returns the claimed `version`, and the new `release(runId, version)` gives up a claim whose run could not start.
