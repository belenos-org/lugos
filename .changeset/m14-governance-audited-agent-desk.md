---
"@lugos/governance": minor
---

Add the audited agent and the audited desk (M14, ADR 0017, section 6). `auditedAgent(agent, options)` gives the sink `run.started`, `approval.applied`, `hook.decision`, `approval.raised` and `run.ended` entries, a resume's entries before its first pull, and ends the outer stream with `run.error` coded `audit_failed` when the sink fails (a resume is never pulled; a run in progress is aborted and drained). `auditedDesk(desk, options)` gives `approval.requested`, `approval.answered` (refused answers included), `run.claimed`, `resume.refused` and `run.released` entries; a durable desk stays durable, and a refused `run.claimed` releases the claim before rejecting with `audit_failed`. Entries hold no content by default; `content: 'entry'` adds the free-text reasons.
