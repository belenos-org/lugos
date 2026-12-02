# Export coverage of the usage tests

| Package | Entry | Used | Excluded | Missing |
|---|---|---|---|---|
| `@lugos/a2a` | `.` | 5 | 0 | 0 |
| `@lugos/a2ui` | `.` | 10 | 0 | 0 |
| `@lugos/ag-ui` | `.` | 18 | 0 | 0 |
| `@lugos/core` | `.` | 86 | 6 | 0 |
| `@lugos/elysia` | `.` | 3 | 0 | 0 |
| `@lugos/evals` | `.` | 24 | 0 | 0 |
| `@lugos/hitl` | `.` | 26 | 0 | 0 |
| `@lugos/mcp` | `.` | 5 | 0 | 0 |
| `@lugos/otel` | `.` | 3 | 0 | 0 |
| `@lugos/provider-http` | `.` | 14 | 1 | 0 |
| `@lugos/rag` | `.` | 18 | 0 | 0 |
| `@lugos/testing` | `.` | 17 | 0 | 0 |
| `@lugos/testing` | `./deny-network` | 3 | 0 | 0 |
| `@lugos/testing` | `./contracts` | 8 | 0 | 0 |
| `@lugos/tools` | `.` | 5 | 0 | 0 |

## Exclusions

- `@lugos/core` `.` `ApprovalStatus`: A type of the ApprovalStore port, which the core declares but never calls: @lugos/hitl consumes it (createApprovals, memoryApprovalStore) and @lugos/testing's approvalStoreContract defines its behaviour. The core's tests may import neither package (dependency-graph.json, test: []), so no core usage test can show it in use; the hitl usage tests are its documentation.
- `@lugos/core` `.` `ApprovalUpdate`: A type of the ApprovalStore port, which the core declares but never calls: @lugos/hitl consumes it (createApprovals, memoryApprovalStore) and @lugos/testing's approvalStoreContract defines its behaviour. The core's tests may import neither package (dependency-graph.json, test: []), so no core usage test can show it in use; the hitl usage tests are its documentation.
- `@lugos/core` `.` `ApprovalWrite`: A type of the ApprovalStore port, which the core declares but never calls: @lugos/hitl consumes it (createApprovals, memoryApprovalStore) and @lugos/testing's approvalStoreContract defines its behaviour. The core's tests may import neither package (dependency-graph.json, test: []), so no core usage test can show it in use; the hitl usage tests are its documentation.
- `@lugos/core` `.` `Lease`: A type of the RunStore port, which the core declares but never calls: a durable run talks only to a SavePort (make-a-run-durable.test.ts). @lugos/hitl consumes RunStore (memoryRunStore, durable runs) and @lugos/testing's runStoreContract defines its behaviour. The core's tests may import neither package (dependency-graph.json, test: []); the hitl usage tests are its documentation.
- `@lugos/core` `.` `RunClaim`: A type of the ApprovalStore port, which the core declares but never calls: @lugos/hitl consumes it (createApprovals, memoryApprovalStore) and @lugos/testing's approvalStoreContract defines its behaviour. The core's tests may import neither package (dependency-graph.json, test: []), so no core usage test can show it in use; the hitl usage tests are its documentation.
- `@lugos/core` `.` `RunWrite`: A type of the RunStore port, which the core declares but never calls: a durable run talks only to a SavePort (make-a-run-durable.test.ts). @lugos/hitl consumes RunStore (memoryRunStore, durable runs) and @lugos/testing's runStoreContract defines its behaviour. The core's tests may import neither package (dependency-graph.json, test: []); the hitl usage tests are its documentation.
- `@lugos/provider-http` `.` `ProviderErrorOptions`: The constructor options of ProviderError, which only the adapter builds: an application receives a ProviderError and never constructs one.
