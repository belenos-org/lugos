# M14 — first tests observed red at badfabc (FR-GOV31)

Each capability's first acceptance test was written before its code and run while the source of
its package was still the source at `badfabc` (the M14 specification's baseline), so that it failed
on its own assertion before any behaviour was written. The same record is in the notes of the Beads
tasks `lugos-bk0.2` to `lugos-bk0.10`, written before the code. The column "Missing at badfabc"
names an element of the API snapshot that `badfabc` lacked and that the snapshot has once the
capability is built.

| Capability | Criterion | First test | Snapshot | Missing at badfabc | First failing assertion |
|---|---|---|---|---|---|

Notes:

- FR-GOV8 is not a capability of FR-GOV31, but its test was also observed red first. The test in
  `scripts/test/deps.test.ts` failed before the graph entry: `toEqual` on the check of the clean
  package, which reported `@lugos/governance: not listed in dependency-graph.json (a new package
  needs an ADR)` instead of no violation.
