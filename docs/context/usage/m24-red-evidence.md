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
