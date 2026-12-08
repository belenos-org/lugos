---
"@lugos/ag-ui": minor
---

A durable resume that approved a tool call now keeps its claim when its run is refused right after `run.started`, as a non-durable one already did (ADR 0020, section 4, amended on 8 December 2026). `aguiHandler` calls `release` after such a refusal only when the resume approves no tool call: an approved tool may have run with nothing saved after the claim, and a release would let a second resume run it again. Release such a claim after checking, as for a non-durable resume.
