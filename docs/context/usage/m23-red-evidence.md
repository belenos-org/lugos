# M23 — first tests observed red (FR-PLG14)

Each criterion's first test is written before the code it drives and run without that code, so
that it fails on its own assertion. `scripts/test/m23-evidence.test.ts` (`FR-PLG14:`) checks that
each row names a criterion of M23 in one of its languages (`gates` for a gate test under
`scripts/test/`), a test that exists and carries its ID, its base commit and its first failing
assertion; once M23 is in exit, also that every criterion has a row in each of its languages.

## Gates (T1, `lugos-6dg.1`)

`bun test scripts/test/m23-evidence.test.ts` in the pinned Bun image. For FR-PLG1 and FR-PLG2 the
four scripts they drive were put back to the base.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PLG0 | gates | `scripts/test/m23-evidence.test.ts` (`FR-PLG0:`) | the window entries of the amended gate tests | `00c0de17` | `toEqual` on `checkReference`: `[]` against one "differs from the pin record" line per amended file |
| FR-PLG1 | gates | `scripts/test/m23-evidence.test.ts` (`FR-PLG1:`) | the `typing-extensions` row of `LICENCE_EXCEPTIONS`, and its use in `licences-python.ts` | `00c0de17` | `toEqual` on `typing-extensions` under PSF-2.0: `[]` against "is not in the allow-list" |
| FR-PLG2 | gates | `scripts/test/m23-evidence.test.ts` (`FR-PLG2:`) | `rustLugos` in `deps-rust.ts`, the third-party import rule of `deps-python.ts` | `00c0de17` | `toEqual` on the plugins' own use: `[]` against "`@lugos/ag-ui` may not depend on `@lugos/hitl`"; then, with the key read, on the planted `import fastapi` of `lugos-ag-ui`, which nothing reported |
| FR-PLG14 | gates | `scripts/test/m23-evidence.test.ts` (`FR-PLG14:`) | this record | `00c0de17` | `toBe` on the record's existence: `true` against `false` |
