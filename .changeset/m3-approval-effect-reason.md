---
'@lugos/core': minor
'@lugos/hitl': minor
'@lugos/testing': minor
---

Approval requests carry the tool's effect, and records keep the request's own reason. `@lugos/core` adds `ApprovalRequest.effect`, set for a request about a tool call (`needsApproval` or a `beforeTool` interrupt) and absent for a `beforeModel` interrupt, and `ApprovalRecord.requestReason`, distinct from the answer's `reason`; `Effect` is now declared next to `ToolCall`, with the same export. `@lugos/hitl` `record` fills `effect` and `requestReason`. `@lugos/testing` adds an `approvalStoreContract` case checking that a store keeps `effect` and `requestReason` through `answer` and every read. Breaking for third-party `ApprovalStore` adapters: a store that drops either field now fails the contract.
