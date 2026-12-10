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
