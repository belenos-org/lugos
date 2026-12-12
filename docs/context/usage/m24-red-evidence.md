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

## Rules, JSON storage and `openStores` (T2, `lugos-2gq.4`)

`bun test typescript/packages/stores` in the pinned Bun image. **How the red was seen:** a first
version of the code was drafted before these tests, against the order this project asks for. Each
test was then run with the code it drives taken out: a stub, or a version without the one rule, as
the third column says. The faults of the first real version are red in the ordinary sense: the
tests found them, or the campaign did and a test was written before the repair.

| Criterion | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|
| FR-STO1 | `typescript/packages/stores/test/acceptance/record-storage-contract.test.ts` "FR-STO1: …", the JSON storage, first part | `jsonStorage`: a stub in memory that accepts every change | `b2debbc9` | `expect(await brokenRules(() => jsonStorage(fresh()))).toEqual([])`: received 11 broken rules, "replace: a change from any other revision is refused and changes nothing" first |
| FR-STO1 | `typescript/packages/stores/test/acceptance/record-storage-contract.test.ts` "FR-STO1: …", the JSON storage, both parts, on the first real version | The answer to a creation over a mark, whose name `1.json` the deletion had freed | `b2debbc9` | `toEqual([])`: received "delete: over a mark, a late save and a creation as new are refused, …", and "one change per revision" from the races |
| FR-STO2 | `typescript/packages/stores/test/acceptance/run-and-approval-contracts.test.ts` "FR-STO2: …" | `jsonStorage`, same stub: 6 cases of the two contracts fail too | `b2debbc9` | `expect(await approvals.forRun('run-1')).toEqual([answered])`: received `[]` |
| FR-STO3 | `typescript/packages/stores/test/acceptance/processes.test.ts` "FR-STO3: …" | `jsonStorage`, same stub | `b2debbc9` | `toEqual({ count: 24, problems: [] })`: received `count: 0` and "without a kill: … the run never ended" |
| FR-STO4 | `typescript/packages/stores/test/acceptance/processes.test.ts` "FR-STO4: …" | `jsonStorage`, same stub | `b2debbc9` | `toEqual({ count: 4, problems: [] })`: received "resume-0: 0 winners", "resume-0: 0 effects" |
| FR-STO5 | `typescript/packages/stores/test/acceptance/processes.test.ts` "FR-STO5: …" | `jsonStorage`, same stub | `b2debbc9` | `toEqual({ count: 12, problems: [] })`: received "history 0: no order explains the run, approval, state" and 11 others |
| FR-STO6 | `typescript/packages/stores/test/acceptance/state-folder.test.ts` "FR-STO6: …" | `jsonStorage`, same stub: no file in the folder | `b2debbc9` | `expect(runs).toHaveLength(1)`: received length 0 |
| FR-STO7 | `typescript/packages/stores/test/acceptance/state-folder.test.ts` "FR-STO7: …" | The laziness of the package: a version that opens stores when it is imported | `b2debbc9` | `toEqual({ ended: 'run.finished', opens: 'function', read: [] })`: received `read: ["XDG_STATE_HOME"]` |
| FR-STO8 | `typescript/packages/stores/test/acceptance/state-folder.test.ts` "FR-STO8: …" | The check of the ids | `b2debbc9` | `rejects.toMatchObject({ code: 'config_invalid', … })`: the promise resolved |
| FR-STO9 | `typescript/packages/stores/test/unit/json-storage.test.ts` "FR-STO9: …", hard links | `jsonStorage`, same stub | `b2debbc9` | `toThrow(/hard links.*give another one.*EPERM/)`: the function did not throw |
| FR-STO9 | `typescript/packages/stores/test/unit/json-storage.test.ts` "FR-STO9: …", short writes, then the process killed at each step | `jsonStorage`, same stub | `b2debbc9` | `toEqual(held)`: received `undefined`; `expect(now).toBe(after)`: received `{"n":8}`, not `{"after":true}` |
| FR-STO10 | `typescript/packages/stores/test/unit/json-storage.test.ts` "FR-STO10: …", others that change or purge the record; a connection lost | The answer to `unknown` in `openStores`: a version that takes it as `ok` | `b2debbc9` | `rejects.toBeInstanceOf(StoreUnknownOutcome)`: the promise resolved |
| FR-STO10 | `typescript/packages/stores/test/unit/json-storage.test.ts` "FR-STO10: …", a plain late writer | `jsonStorage`, same stub | `b2debbc9` | `toBe('moved')`: received `"ok"` |
| FR-STO10 | `typescript/packages/stores/test/unit/json-storage.test.ts` "FR-STO10: …", a deletion that another process finishes, its writer asleep | Two faults of the first real version, the first one found by Porcupine (below) | `b2debbc9` | `expect(await late.replace(key, 2, '3', index)).toBe('ok')`: received `"moved"`; `toEqual({ revision: 2, deleted: true })`: received `undefined` |
| FR-STO21 | `typescript/packages/stores/test/unit/json-storage.test.ts` "FR-STO21: …" | The refusal of a damaged file: a version that gives the older revision | `b2debbc9` | `toBeInstanceOf(StoreDamaged)`: received the older request |
| FR-STO22 | `typescript/packages/stores/test/unit/json-storage.test.ts` "FR-STO22: …" | The attempts of `openStores`: a version that tries once | `b2debbc9` | `expect(attempts).toBe(50)`: received 1 |

The fault that Porcupine found: the process that ends a deletion removes every draft in the
record's folder, the one of a writer that starts from the mark included. That writer's change was
refused although the record had not moved. Of 120 storage races, 8 were refused by Porcupine and by
our own check; under load, 74 of 1,600. After the repair, none of 1,600.

### After the review of T2

A review of T2 asked for changes. Each of these tests was written, then run on the code of
`c7f00e85`, before the code that answers it.

| Criterion | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|
| FR-STO10 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO10: …", two processes, each paused at every call | File names that are never used twice, and a proof of one's own change | `c7f00e85` | `expect(await sample(folder, 24, 4_000)).toEqual([])`: received the scenarios that no order explains, 94 of 5,000 in a first sample |
| FR-STO10 | `typescript/packages/stores/test/acceptance/processes.test.ts` "FR-STO10: …", two processes that create and delete, two that purge | The same | `c7f00e85` | `expect(problems, storage).toEqual([])`: received "0-0: ok from 0, then read , not …", a creation acknowledged, then lost; red 10 times of 10 |
| FR-STO10 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO10: …", two sweeps, one asleep | One sweep only counts a mark | `c7f00e85` | `toBe(5)`: received 6 |
| FR-STO10 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO10: …", a deletion killed just after its mark, then a new record | The removal of the old text by the creation that follows | `c7f00e85` | `expect(holds(folder, 'text of old')).toBe(false)`: received `true` |
| FR-STO9 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO9: …", a creation killed before any of its calls | The removal of its drafts by a purge | `c7f00e85` | `toBe(hours < 1)`: expected `false`, received `true` ("purge after 2 h") |
| FR-STO9 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO9: …", what a power cut could lose | The flush of a purge before it removes files | `c7f00e85` | `expect(flushed(moved, removed, dirname(from))).toBe(true)`: received `false` |
| FR-STO10 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO10: …", a disk that fails after the change took its name | `unknown` for any error after the name is taken | `c7f00e85` | `expect(['ok', 'unknown']).toContain(outcome)`: received "Error: EIO: i/o error" |
| FR-STO10 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO10: …", ids in sequence that start again | The random part of each `openStores` | `c7f00e85` | `rejects.toBeInstanceOf(StoreUnknownOutcome)`: the promise resolved |
| FR-STO21 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO21: …", files that lugos did not write | Lists that ignore them | `c7f00e85` | `expect(pending).toEqual([requestOf('request-1')])`: received an `ENOTDIR` error |
| FR-STO21 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO21: …", a damaged record, listed, then deleted | Its key and its revision in `damaged` | `c7f00e85` | `toMatchObject([{ key: long, revision: 2 }])`: received its file name only |
| FR-STO21 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO21: …", a record of 1 MB, listed without its body | The reading of the first line only | `c7f00e85` | `expect(bytes).toBeLessThan(100_000)`: received 1000121 |
| FR-STO9 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO9: …", a body that is not JSON, a date that is no number | Their refusal | `c7f00e85` | `rejects.toMatchObject({ code: 'config_invalid' })`: the promise resolved |
| FR-STO6 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO6: …", a folder where others can write, or that holds a link | The refusal of that folder | `c7f00e85` | `toThrow(/others can write.*chmod go-w/)`: the function did not throw |

Two more came from the new tests themselves, red on the new code before its repair:

| Criterion | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|
| FR-STO10 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO10: …", another process that removes a folder while this one makes it | A second try of `mkdir`; the race of real processes above had found the raw error, 12 times in 200 runs on a busy machine | `c7f00e85` | `expect(purged).toBe(1)`: received "Error: EEXIST" |
| FR-STO21 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO21: …", a record that another program wrote again | The same check of the form with and without bodies | `c7f00e85` | `toMatchObject({ found: [], damaged: [{ key, revision: 1 }] })`: received the record in `found` |

These tests hold on the code of `c7f00e85`, or fail there only because the files moved. A fault of
`scripts/faults/stores.json`, planted in the new code, shows that each one detects:

| Criterion | First test | Fault planted | Base | First failing assertion |
|---|---|---|---|---|
| FR-STO10 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO10: …", a save, a creation or a deletion killed, then a deletion | `erase-keeps-the-drafts` | `c7f00e85` | `expect(holds(folder, 'text of')).toBe(false)`: received `true` |
| FR-STO10 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO10: …", a purge killed, then repeated | `purge-keeps-what-it-moved` | `c7f00e85` | `expect(holds(folder, 'text of')).toBe(false)`: received `true` |
| FR-STO10 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO10: …", a late writer that takes an old name during a deletion | `erases-in-one-pass` | `c7f00e85` | `expect(holds(folder, 'text of')).toBe(false)`: received `true` |
| FR-STO10 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO10: …", a writer that sleeps before its draft | `no-second-look-before-the-name` | `c7f00e85` | `toEqual({ outcome: 'moved' })`: received another outcome |
| FR-STO2 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO2: …", labels, a date of creation and a field of a later version | `labels-dropped` | `c7f00e85` | `toMatchObject({ labels: { subject: 'ana' }, … })`: received no label |

Every fault of that catalogue is caught by a test of the package ([campaign](m24-campaign.md)).

### After the second review of T2

Red at `93d7321e`, the tip before them:

| Criterion | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|
| FR-STO10 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO10: …", a creation killed before any of its calls, then the record deleted | The removal, by a deletion, of what a creation prepared | `93d7321e` | `expect(holds(folder, 'text of dead')).toBe(false)`: received `true` |
| FR-STO10 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO10: …", a save killed while the record is deleted | The removal, by any purge, of the old drafts beside a mark | `93d7321e` | `expect(holds(folder, 'text of')).toBe(false)`: received `true` |
| FR-STO9 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO9: …", a record that exists and the draft of a dead creation | The flush of that removal | `93d7321e` | `expect(flushed).toBeGreaterThan(removed)`: received -1 |
| FR-STO21 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO21: …", a record whose files a person removed, its folder left | Its key, and `StoreDamaged` from each change | `93d7321e` | `toEqual([damaged])`: received no `key` |
| FR-STO6 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO6: …", a folder of another user, or of root | The refusal of the first one | `93d7321e` | `toThrow(/belongs to another user…/)`: the function did not throw |

These passed at once, since the code already held: each was seen red with a fault of the catalogue
planted.

| Criterion | First test | Fault planted | Base | First failing assertion |
|---|---|---|---|---|
| FR-STO10 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO10: …", a creation that another one overtakes, on two kinds of file system | `only-enotempty` | `93d7321e` | `toBe('moved')`: received "Error: EEXIST" |
| FR-STO10 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO10: …", a save asleep just after its change took its name | `followed-change-unknown` | `93d7321e` | `toEqual({ outcome: 'ok' })`: received `unknown` |
| FR-STO8 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO8: …", an id of 1,000 bytes | `hash-is-cut` | `93d7321e` | `toEqual([whole])`: received `id-sha256=44f8` |
| FR-STO21 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO21: …", a damaged record, when the marks are purged | `damaged-record-counted` | `93d7321e` | `toBe(0)`: received 1 |
| FR-STO9 | `typescript/packages/stores/test/unit/json-disk.test.ts` "FR-STO9: …", a record that exists, created again | `refusal-not-flushed` | `93d7321e` | `toContainEqual({ call: 'flush', … })`: received no flush |
