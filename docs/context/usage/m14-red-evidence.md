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
| Deletion (runs, approvals) | FR-GOV2 | `packages/hitl/test/acceptance/managed-stores.test.ts` | `api/hitl.d.ts` | `ManagedRunStoreShape` | `toEqual([])` on the failing delete cases of `runStoreLifecycleContract` against `memoryRunStore({ clock })`, which had no lifecycle method: both delete cases listed |
| Pruning (runs, approvals) | FR-GOV3 | `packages/hitl/test/acceptance/managed-stores.test.ts` | `api/hitl.d.ts` | `PruneQueryShape` | `toEqual([])` on the failing prune cases: the three run prune cases listed |
| Listing (runs, approvals) | FR-GOV4 | `packages/hitl/test/acceptance/managed-stores.test.ts` | `api/hitl.d.ts` | `ListQueryShape` | `toEqual([])` on the failing list cases: the four list cases listed |
| Isolation (runs, approvals) | FR-GOV5 | `packages/hitl/test/acceptance/managed-stores.test.ts` | `api/hitl.d.ts` | `ScopeShape` | `toEqual([])` on the failing isolation cases: the three isolation cases listed |
| Opaque fields | FR-GOV6 | `packages/testing/test/contracts/lifecycle-cases.test.ts` | `api/testing.d.ts` | `opaqueFieldContract` | `toHaveLength(2)` on the opaque-field cases of the stub contract (no case): 0 |
| Views | FR-GOV10 | `packages/governance/test/acceptance/stores.test.ts` | `api/governance.d.ts` | `scoped` | `toMatchObject` on the backing run store's tenant `A`: the run written through the stub views (which ignored the scope) was not listed there with its labels |
| `forget` | FR-GOV11 | `packages/governance/test/acceptance/stores.test.ts` | `api/governance.d.ts` | `forget` | `toEqual` on the ids `forget` returned: empty lists from the stub, which deleted nothing |
| Audited stores | FR-GOV12 | `packages/governance/test/acceptance/stores.test.ts` | `api/governance.d.ts` | `audited` | `toEqual` of the view's `load` with the backing store's tenant `A`: the stub view read the unscoped record |
| Deletion order | FR-GOV24 | `packages/governance/test/acceptance/stores.test.ts` | `api/governance.d.ts` | `ScopedLifecycle` | `toEqual` on the ids of the sweep's run `prune` in tenant `A`: none, as the stub views wrote unscoped |
| Audited agent | FR-GOV13 | `packages/governance/test/acceptance/audit.test.ts` | `api/governance.d.ts` | `auditedAgent` | `toEqual` on the sink's entries of the first run: none, from the stub that returned the agent |
| Audited desk | FR-GOV14 | `packages/governance/test/acceptance/audit.test.ts` | `api/governance.d.ts` | `auditedDesk` | `toEqual` on the entry list of the desk session: none, from the stub that returned the desk |
| Fail-closed audit | FR-GOV15 | `packages/governance/test/acceptance/audit.test.ts` | `api/governance.d.ts` | `auditedAgent` | `toEqual` on the outer stream of a resume whose `approval.applied` the sink refuses: the stub ran the resume to its end |
| Encryption | FR-GOV19 | `packages/governance/test/acceptance/encrypted.test.ts` | `api/governance.d.ts` | `encrypted` | `toEqual` on the refusals of tampered, moved, unkeyed and clear values: every read succeeded through the stub cipher, which authenticated nothing |
| Encryption | FR-GOV17 | `packages/governance/test/acceptance/encrypted.test.ts` | `api/governance.d.ts` | `EncryptOptions` | passed against the stub cipher (the wrappers' contracts and the recovered run); its capability's red is FR-GOV19's, FR-GOV18's `not.toContain('CANARY')` and FR-GOV20's `not.toBe` of two seals of one value |
| Encryption | FR-GOV20 | `packages/governance/test/acceptance/encrypted.test.ts` | `api/governance.d.ts` | `encrypted` | `not.toBe` on the inner states of two records sealed from one value: identical, as the stub drew no IV |
| Metrics | FR-GOV21 | `packages/otel/test/acceptance/metrics.test.ts` | `api/otel.d.ts` | `TraceOptions.meter` | `toHaveLength(14)` on the instruments the hand-written `Meter` saw created at the `tracedAgent` call: 0 |
| Metrics | FR-GOV22 | `packages/otel/test/acceptance/metrics.test.ts` | `api/otel.d.ts` | `TraceOptions.meter` | `toEqual` of the `gen_ai.client.inference.duration` values with the three `chat` spans' durations: none recorded |
| Metrics | FR-GOV23 | `packages/otel/test/acceptance/metrics.test.ts` | `api/otel.d.ts` | `TraceOptions.meter` | `toEqual` on the `gen_ai.invoke_agent.duration` measurements of the first run: none recorded |
| Propagation | FR-GOV25 | `packages/otel/test/acceptance/carrier.test.ts` | `api/otel.d.ts` | `traceCarrier` | `toEqual` on the `traceparent` fields the first model request of run `one` read from its carrier: none, from the stub carrier that injected nothing (the feasibility check of ADR 0017 §9) |
| Propagation | FR-GOV25 | `examples/trace-propagation/trace-propagation.test.ts` | `api/otel.d.ts` | `TraceOptions.carrier` | `toEqual` on the `traceparent` header of the first provider-http model request of the Lyon run: `undefined` |
| Propagation | FR-GOV26 | `examples/trace-propagation/trace-propagation.test.ts` | `api/mcp.d.ts` | `McpOptions.meta` | `toEqual` on the `_meta.traceparent` of the first `tools/call` request: `undefined` (`connectMcp` ignored `meta`) |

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
- T4's tests ran at `b4dbf64` (T3's commit), whose hitl source is the source at `badfabc`. FR-GOV2
  to FR-GOV5 failed as recorded above; FR-GOV7 failed with `TypeError: loaded.list is not a
  function` (`fromJSON` returned the plain store). FR-GOV6 already passed for hitl: the memory
  stores at `badfabc` keep any JSON in their slots; its red is the stub contract of T3.
- T5's tests ran at `4c33e60` (T4's commit) with `scoped`, `forget` and `audited` stubbed to their
  final signatures (a view that forwarded without its scope, a `forget` that deleted nothing, an
  `audited` that returned its store): FR-GOV10, FR-GOV11, FR-GOV12 and FR-GOV24 failed as recorded
  above, and FR-GOV29's rejections on `rejects` (`forget` with empty labels resolved). FR-GOV9 is a
  type test, not a capability of FR-GOV31: it compiled against the stubs.
- T6's tests ran at `36e46fe` (T5's commit) with `auditedAgent` and `auditedDesk` stubbed to their
  final signatures (each returned what it wrapped): FR-GOV13 to FR-GOV15 failed as recorded above,
  and FR-GOV16 on `toEqual` of the set of entry types (only `store.deleted` and `store.pruned`).
- T7's tests ran at `d55fe86` (T6's fix-forward commit) with `encrypted` written and
  `runtime/cipher.ts` stubbed to its final signatures (`seal` kept the value's JSON in clear, with
  no IV and no key check; `open` returned it unauthenticated): FR-GOV18 failed on
  `not.toContain('CANARY')` of the serialized inner stores, FR-GOV19 and FR-GOV20 as recorded
  above, and FR-GOV28 (`examples/governed-run/governed-run.test.ts`) on `not.toContain` of its
  input's canary in the inner stores.
- T8's tests ran at `53d6ee6` (T7's commit), whose otel source is the source at `badfabc`:
  `tracedAgent` ignored the `meter` option, so FR-GOV21 to FR-GOV23 failed as recorded above, each
  on its first assertion (the test support's hand-written `Meter` and the vendored fixture of the
  14 instruments were in place).
- T9's tests ran at `77df379` (T8's commit), whose mcp source is the source at `badfabc`, with
  `traceCarrier` stubbed to its final signature (a carrier whose `headers()` gave `{}` and whose
  setter did nothing) and `TraceOptions.carrier` accepted but unused: FR-GOV25 and FR-GOV26 failed
  as recorded above, and FR-GOV27 (in both files) on `toBe('00')` of the version a model request
  read from the carrier during its run (none). The example's cassettes, written by its own code,
  were first checked against the requests the run sends, before any carrier code.
- T10's test (`scripts/test/m14-evidence.test.ts`) ran at `8a8ca8f` (T9's commit), with its fixture
  of the suite and of the core at `badfabc` in place and the documents of T2 to T9 unchanged:
  FR-GOV29 failed on `toContain('makes no claim of compliance or certification')` of
  `docs/guides/governance.md`, and FR-GOV30 on `toBeGreaterThan` of the position of
  `### Keep runs and approvals per tenant` in `docs/guides/hitl.md` (-1: no M14 guide section yet;
  the glossary rows of ADR 0017 were also absent). FR-GOV0, FR-GOV1 and FR-GOV31 passed: they
  check what T2 to T9 left, which kept the suite and the core within the allowances and this
  record complete.
