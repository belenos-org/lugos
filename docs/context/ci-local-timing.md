# ci-local timing

How long `scripts/ci-local.sh all` takes, stage by stage, measured with the timing table it prints at its end (lugos-270). Machine: 32 cores, 60 GB of memory, Fedora, rootless podman. Seconds, wall clock.

## Method

- **Warm:** three runs of `all` one after the other on the same worktree, every cache filled (`node_modules`, `.cache/`, `rust/target`, the images). The median of the three is kept.
- **Cold:** the first full run in a fresh worktree: `node_modules`, `.cache/` and `rust/target` empty, filled by an `install` a minute before (37.9 s); the images were already pulled.
- Each run was started only when no other `ci-local.sh` run was active on the machine, and the load average was recorded at its start. Other workers' runs on other worktrees started during most runs anyway (`warm1`, `warm2` and the cold run overlapped one or two other runs for most of their length; `warm3` for about a minute). Their effect shows on the Rust lane (`rs-test` 27.1 s with an overlap, 19.6 s nearly without), much less on `py-check`, which is serial.

## Before (`cd38a063` with the lock and the timing table)

| Stage | Lane | Warm 1 | Warm 2 | Warm 3 | Warm median | Cold |
|---|---|---:|---:|---:|---:|---:|
| dco | | 0.2 | 0.3 | 0.2 | 0.2 | 0.1 |
| pin | | 0.7 | 0.7 | 0.6 | 0.7 | 0.4 |
| install | | 1.9 | 1.9 | 2.0 | 1.9 | 37.9 |
| check | | 4.9 | 4.9 | 4.8 | 4.9 | 4.5 |
| test-bun | node | 39.6 | 36.3 | 36.8 | 36.8 | 39.4 |
| test-node | node | 6.8 | 5.4 | 5.3 | 5.4 | 6.6 |
| test-node24 | node | 5.1 | 4.4 | 4.4 | 4.4 | 6.0 |
| test-node26 | node | 4.8 | 4.3 | 4.0 | 4.3 | 6.9 |
| py-check | python | 354.7 | 354.3 | 330.2 | **354.3** | 455.8 |
| py-test | python | 46.8 | 46.7 | 45.7 | 46.7 | 47.8 |
| py-test-latest | python | 29.1 | 29.7 | 29.2 | 29.2 | 30.6 |
| py-pack | python | 10.8 | 10.9 | 10.7 | 10.8 | 11.4 |
| rs-check | rust | 28.6 | 25.3 | 26.4 | 26.4 | 50.7 |
| rs-test | rust | 27.1 | 19.2 | 19.6 | 19.6 | 62.0 |
| rs-test-latest | rust | 12.6 | 11.6 | 10.3 | 11.6 | 45.2 |
| rs-pack | rust | 20.9 | 17.7 | 13.8 | 17.7 | 43.9 |
| interop | | 5.1 | 5.2 | 5.2 | 5.2 | 10.1 |
| pack | | 7.2 | 7.2 | 7.0 | 7.2 | 8.4 |
| lane node | | 56.4 | 50.3 | 50.5 | 50.5 | 58.9 |
| lane python | | 441.5 | 441.6 | 415.8 | **441.5** | 545.6 |
| lane rust | | 89.2 | 73.8 | 70.1 | 73.8 | 201.9 |
| **all** | | 461.5 | 461.8 | 435.6 | **461.5** | 570.5 (+37.9 install) |

Load average (1 min) at the start of each run: 7.5 (cold), 11.4, 12.0, 10.6; about 7 of it came from processes outside lugos.

**Critical path:** `dco`, `pin`, `install`, `check` (8 s), then the python lane (441 s), then `interop` and `pack` (12 s). `py-check` alone is 354 s, 77 % of the run. Inside it (measured alone in the uv 3.11 image): `check-python.ts` 278 s, of which pyright strict over `python/` 111 s and one `pyright --verifytypes` process per package, one after the other, up to 33 s each; `check-api.ts --python` (one `pyright --createstub` per package, one after the other) 31 s; the planted tests 13 s. The rust lane (74 s) and the node lane (51 s) end long before.

## After (`py-check` runs its pyright processes at once)

The only change is inside `py-check` (lugos-270): pyright strict runs with `--threads 8` (111 s alone became 12 s, the same 576 files analyzed), and the `--verifytypes` and `--createstub` processes, one per package, run at once in a pool of up to a third of the cores. The stages, the lanes, their order and every check are the same. Three runs of `all`, warm, measured as above; `after1` and `after3` overlapped other workers' runs for most of their length, `after2` overlapped none. Load average at their start: 10.0, 9.0, 12.9.

| Stage | Lane | After 1 | After 2 | After 3 | After median | Before median |
|---|---|---:|---:|---:|---:|---:|
| dco | | 0.2 | 0.2 | 0.2 | 0.2 | 0.2 |
| pin | | 0.7 | 0.7 | 0.7 | 0.7 | 0.7 |
| install | | 2.0 | 1.9 | 2.0 | 2.0 | 1.9 |
| check | | 4.9 | 4.9 | 4.9 | 4.9 | 4.9 |
| test-bun | node | 47.3 | 48.1 | 47.9 | 47.9 | 36.8 |
| test-node | node | 6.2 | 6.4 | 8.0 | 6.4 | 5.4 |
| test-node24 | node | 4.6 | 4.4 | 6.2 | 4.6 | 4.4 |
| test-node26 | node | 4.5 | 4.4 | 5.0 | 4.5 | 4.3 |
| py-check | python | 80.9 | 77.4 | 86.0 | **80.9** | 354.3 |
| py-test | python | 65.0 | 48.1 | 54.4 | 54.4 | 46.7 |
| py-test-latest | python | 32.4 | 29.5 | 30.0 | 30.0 | 29.2 |
| py-pack | python | 11.4 | 11.1 | 11.4 | 11.4 | 10.8 |
| rs-check | rust | 41.1 | 42.4 | 40.6 | 41.1 | 26.4 |
| rs-test | rust | 23.7 | 23.4 | 24.1 | 23.7 | 19.6 |
| rs-test-latest | rust | 14.4 | 10.4 | 12.7 | 12.7 | 11.6 |
| rs-pack | rust | 27.6 | 14.3 | 22.5 | 22.5 | 17.7 |
| interop | | 5.3 | 5.2 | 5.4 | 5.3 | 5.2 |
| pack | | 7.6 | 7.1 | 7.5 | 7.5 | 7.2 |
| lane node | | 62.6 | 63.3 | 67.1 | 63.3 | 50.5 |
| lane python | | 189.7 | 166.0 | 181.8 | **181.8** | 441.5 |
| lane rust | | 106.7 | 90.5 | 99.9 | 99.9 | 73.8 |
| **all** | | 210.4 | 186.1 | 202.6 | **202.6** | 461.5 |

`all` takes 56 % less time (461.5 s to 202.6 s). The other lanes' stages are slower by a few seconds, since `py-check` now uses the cores they used alone, but they still end first. **Critical path:** still the python lane (`py-check` 81 s, `py-test` 54 s, `py-test-latest` 30 s, `py-pack` 11 s), then the rust lane 82 s behind it.

## Not done, and why

- **Moving a stage to another lane** (for example `py-test-latest`, which uses its own environment, `.venv-3.14`, to the node lane): `scripts/test/ci-local.test.ts`, a pinned gate test, holds each lane's stages, so a new lane layout is a change of a frozen test and of the pipeline's shape, the maintainer's decision.
- **`interop` and `pack` at once:** both build `dist/` (`scripts/build.ts` empties it), so two at once can fail each other; together they take 13 s.
- **`check` during the lanes:** it lists the git-ignored paths and scans the tree the lanes write into; it takes 5 s.
- **The Python packages' suites at once in `py-test` and `py-test-latest`:** the output would interleave and a timing-sensitive test could become flaky under the load (lugos-fc0); a possible follow-up, about 25 s.

## After the rebase onto `a25d08cd`

| Run | Base | Python packages | py-check | lane python | all | Overlap |
|---|---|---:|---:|---:|---:|---|
| rebase | `a25d08cd` (M19 T4) | 15 (with a2a, a2ui, ag-ui, mcp) | 79.1 | 177.4 | **198.6** | none: no other tree's `ci-local.sh` run during it (load average 10.0 at its start) |
