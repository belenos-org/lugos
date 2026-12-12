---
"@lugos/stores": minor
"@lugos/testing": minor
---

Create the `@lugos/stores` package (M24, ADR 0030) with the `RecordStorage` port: what a database must do to hold the records of lugos. `@lugos/testing/contracts` gains its contract in two parts, `recordStorageContract(make)` for the rules in one process and `recordStorageRace(seed)` for several, with the shapes of the port's types.
