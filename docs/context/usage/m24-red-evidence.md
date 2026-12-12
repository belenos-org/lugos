# M24 — first tests observed red (FR-STO20)

Each criterion's first test is written before the code it drives and run without that code, so
that it fails on its own assertion. `scripts/test/m24-evidence.test.ts` (`FR-STO20:`) checks that
each row names a criterion of M24, a test that exists and carries its ID, its base commit and its
first failing assertion; once M24 is in exit, also that every criterion has a row.

## Port, contract and gates (T1, `lugos-2gq.3`)

`bun test` in the pinned Bun image. For FR-STO1 the contract was a stub: one case that checks
nothing, and a race that does nothing and finds no fault. The test and the broken storages were
complete, so the failure says that the stub accepts a storage that loses saves. FR-STO1 is complete
only with the JSON storage of T2, which must pass both parts.

| Criterion | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|
| FR-STO0 | `scripts/test/m24-evidence.test.ts` "FR-STO0: given the tree at each M24 commit, …" | The package `@lugos/stores` | `13d13985` | `toContain('typescript/packages/stores/package.json')`: the manifests of the workspace do not hold it |
| FR-STO1 | `typescript/packages/stores/test/acceptance/record-storage-contract.test.ts` "FR-STO1: …", first part (one process) | The cases of `recordStorageContract` | `13d13985` | `toContain('replace: of eight changes at once from one revision, one is accepted')`: received `[]` for the storage that looks, then writes |
| FR-STO1 | `typescript/packages/stores/test/acceptance/record-storage-contract.test.ts` "FR-STO1: …", second part (several processes) | The work and the check of `recordStorageRace` | `13d13985` | `toContain('one change per revision')`: received `[]` for the storage that looks, then writes |
| FR-STO20 | `scripts/test/m24-evidence.test.ts` "FR-STO20: given the red-evidence record, …" | This record | `13d13985` | `expect(exists(RECORD)).toBe(true)`: received `false` |

## Parties, approver and `authorize` in TypeScript (T4, `lugos-2gq.8`)

`bun test` in the pinned Bun image, on the sources of the base commit and before any source of T4
was written. The 25 tests of `typescript/packages/hitl/test/acceptance/` `authorize.test.ts`, `parties.test.ts` and
`right-histories.test.ts` failed, each on an assertion.

| Criterion | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|
| FR-STO16 | `typescript/packages/hitl/test/acceptance/parties.test.ts` "FR-STO16: given a run with parties, …" | `parties` on the run record, `approver` and `authorization` on an answer, `ctx.approval` | `82f9c87e` | `expect(stored?.parties).toEqual(PARTIES)`: received `undefined` |
| FR-STO16 | `typescript/packages/governance/test/acceptance/parties.test.ts` "FR-STO16: given a run with parties whose call is approved …" | The three fields on `AuditEntry` (the core and the desk had theirs by then) | `82f9c87e` | The entries of the agent lack `parties` |
| FR-STO17 | `typescript/packages/hitl/test/acceptance/authorize.test.ts` "FR-STO17: given an approved call that had its effect before its process was killed, …" | `authorize` on the agent | `82f9c87e` | `expect(effects).toHaveLength(1)`: received 2; the retried call ran again with the right withdrawn |

FR-STO2 (T2, T3) also asks for the cases of the new fields in the store contracts. They are here:
`typescript/packages/testing/test/contracts/party-fields.test.ts` failed because a store that drops
the fields passed every case (received `[]`, not the case that names them).

The other rows of the two tables of ADR 0030 (sections 5 and 13), in `authorize.test.ts` unless
another file is named:

| Row | First failing assertion at the base |
|---|---|
| Allowed: asked once, before the begin | The order has no `authorize c1` before the begin |
| Never started, refused | The model reads the result `ticket done`, not `denied` |
| Idempotent rerun; journal holds the outcome | No check was recorded (`[]`) |
| Unknown outcome, no approved retry | The check of the approved retry: 0, not 1 |
| Form before the start; returned form | No check was recorded (length 0) |
| `beforeModel` approved | No check of the tool call of the same run (`[]`) |
| `beforeTool` and `authorize` together | No check of the approved call (0) |
| Lapsed authorization, on a call, a form, an unknown outcome, a hook | The run ends (`end`), not `interrupted` |
| Outage for one call of two; outage, then each answer | No `decision` event of the other call (`[]`); the call ran |
| Desk without `runs` | The record stays `claimed`, not `interrupted` |
| Two held calls in reverse order, and a third | The ids of the requests are `undefined` |
| Status of a held run | `finished`, not `stranded` |
| Time limit, late answer | `end`, not `interrupted` |
| Lease lost, or signal fired, during the check | The effect happened |
| Two processes at once | Both ended the run |
| Signed token (`parties.test.ts`) | The promise did not reject |
| `validUntil` already past (`parties.test.ts`) | `ok`, not `invalid` |
| `identify` of the Elysia plugin (`elysia/test/acceptance/approver.test.ts`) | Never called (`[]`); 200, not 500; no `metadata.lugos.held` |

Two tests did not go red this way. `typescript/packages/core/test/unit/authorize.test.ts` was
written after its code, and seen failing with the two checks removed: `did not throw`, and
`input_invalid` instead of `tool_outcome_unknown`. The governance test of a refused signed token
passed from the start: it guards the audit, which copied no refused value before T4 either.

### After the coordinator's review

Two corrections, each seen red at `6c70b6ac`, the tip before them.

| Criterion | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|
| FR-STO14 | `typescript/packages/governance/test/acceptance/sealed-references.test.ts` "FR-STO14: given texts planted in the parties of a run …" (the new fields only; the storages are T2 and T3) | The parties, the approver and the authorization sealed by `encrypted` | `6c70b6ac` | `expect(text).not.toContain('PLANTED')`: the raw run holds the agent's `subject` |
| FR-STO17 | `typescript/packages/hitl/test/acceptance/authorize.test.ts` "given a form the tool returned while it ran, when its next start is refused, …", beside the criterion's first test | A returned form recognised without a run store | `6c70b6ac` | "ask, 0 answered, nothing, run store: false": `denied`, not `tool_outcome_unknown` |

In the same run, 13 of the 1,500 random histories broke the new rule "never `denied` about a call that had returned a form"; a reference in clear was accepted where a sealed one is expected. The test of a human who declines such a form passed from the start: it guards today's documented result.

### After the independent review

Corrections seen red at `9acafe89`, the tip before them.

| Criterion | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|
| FR-STO17 | `typescript/packages/hitl/test/acceptance/authorize.test.ts` "given an authorization that lapses after the resume, …", beside the criterion's first test | The lapse read again just before the start | `9acafe89` | "ticket, run store: true, slow: c1": the effects are `c1` and `c2`, not `c1` alone |
| FR-STO14 | `typescript/packages/governance/test/acceptance/sealed-references.test.ts` "given a reference in clear, …", beside the criterion's first test | A clear `user` with no agent, or beside sealed parties, refused | `9acafe89` | `rejects.toMatchObject({ code })`: the promise resolved |

The other points of the review, in the test files of `hitl` unless another is named:

| Point | First failing assertion at that tip |
|---|---|
| A returned form whose reason was rewritten, or whose tool gained an `elicitation` | "twice, nothing, run store: false": `denied`, not `tool_outcome_unknown` |
| A returned form whose input no longer validates | "ask, run store: true": `input_invalid`, not `tool_outcome_unknown` |
| `began` on the request (`core/test/unit/authorize.test.ts`) | `expect(asked[0]?.began).toBe(true)`: received `undefined` |
| A past authorization with no `authorize` (the same file) | `runs` is 1, not 0, at the very `validUntil` |
| A repeated answer after its `validUntil` | `{ kind: 'invalid' }`, not the record; over the Elysia plugin, 400, not 200 |
| A held form recorded without `asker` | The promise was rejected: "an elicitation is recorded with asker" |
| `authorize` and the tool share one approval (`core/test/unit/authorize.test.ts`) | The tool receives the `forged` subject |
| Signed tokens after `ghs_`, after `%20`, padded | The promise of `start()` resolved: the party was accepted |
| Long references | `invalid` for base64 ids with dots; ten seconds in all, for a limit of four |

The random histories, with the new events, broke a guarantee 38 times in 1,500 on the state machine and the shell of that tip.

Six tests passed from the start: they guard faults that the reviewer had planted and that no test caught. Each was seen failing with its fault planted: `identify` not awaited, `identify` that gives the actor, `authorize` given the unvalidated input, a time limit that does not fire the signal, a denial that loses its approver at the resume, and a lapsed `beforeModel` approval that calls the model.
