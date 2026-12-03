# M14 — first tests observed red at badfabc (FR-GOV31)

Each capability's first acceptance test was written before its code and run while the source of
its package was still the source at `badfabc` (the M14 specification's baseline), so that it failed
on its own assertion before any behaviour was written. The same record is in the notes of the Beads
tasks `lugos-bk0.2` to `lugos-bk0.10`, written before the code. The column "Missing at badfabc"
names an element of the API snapshot that `badfabc` lacked and that the snapshot has once the
capability is built.

| Capability | Criterion | First test | Snapshot | Missing at badfabc | First failing assertion |
|---|---|---|---|---|---|
| Deletion | FR-GOV2 | `packages/testing/test/contracts/lifecycle-cases.test.ts` | `api/testing.d.ts` | `conversationStoreLifecycleContract` | `toEqual([])` on the failing delete cases of the stub `memoryConversationStore` (lifecycle methods that delete nothing): both delete cases listed |
| Pruning | FR-GOV3 | `packages/testing/test/contracts/lifecycle-cases.test.ts` | `api/testing.d.ts` | `runStoreLifecycleContract` | `toEqual([])` on the failing prune cases of the stub store: both shared prune cases listed |
| Listing | FR-GOV4 | `packages/testing/test/contracts/lifecycle-cases.test.ts` | `api/testing.d.ts` | `ListQueryShape` | `toEqual([])` on the failing list cases of the stub store: the four list cases listed |
| Isolation | FR-GOV5 | `packages/testing/test/contracts/lifecycle-cases.test.ts` | `api/testing.d.ts` | `ScopeShape` | `toEqual([])` on the failing isolation cases of the stub store (scope ignored): the three isolation cases listed |
| Opaque fields | FR-GOV6 | `packages/testing/test/contracts/lifecycle-cases.test.ts` | `api/testing.d.ts` | `opaqueFieldContract` | `toHaveLength(2)` on the opaque-field cases of the stub contract (no case): 0 |

Notes:

- FR-GOV8 is not a capability of FR-GOV31, but its test was also observed red first. The test in
  `scripts/test/deps.test.ts` failed before the graph entry: `toEqual` on the check of the clean
  package, which reported `@lugos/governance: not listed in dependency-graph.json (a new package
  needs an ADR)` instead of no violation.
- T3's tests ran twice before the code, at `bfaed8f` (T2's commit) with the testing package's
  new modules in place: first with the four contract functions stubbed to return no case, where
  FR-GOV2 to FR-GOV5 failed on `toBeGreaterThan(0)` (no case of the capability) and FR-GOV6 as
  recorded above; then with the contracts written and `memoryConversationStore` stubbed to its
  final signature with lifecycle methods that delete and list nothing and ignore the scope, where
  FR-GOV2 to FR-GOV5 failed as recorded above.
