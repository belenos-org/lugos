# M24 — campaign on the storages (FR-STO1, FR-STO3 to FR-STO5, FR-STO10)

The oracles are the log of an outside service, the raw files and
[Porcupine](https://github.com/anishathalye/porcupine), never the store under test. The normal gate
runs a short version with fixed seeds (`processes.test.ts` of `@lugos/stores`, on Bun and on Node).
T8 runs the campaign again at exit, for every storage and every language.

## JSON, TypeScript (T2, 2026-12-12)

`scripts/stores-campaign/run.sh json`, measured on commit `078710b6`, on Bun, Linux, btrfs, on a
machine that other work kept busy. It replaces the campaign run before the review of T2, whose
storage could lose a creation after a purge and whose parts did not show it.

| Part | Criterion | Count | Problems |
|---|---|---|---|
| Processes killed, then the run finished by another | FR-STO3 | 220 | 0: no effect doubled, no answer lost, no file unreadable |
| Eight processes resume one run | FR-STO4 | 100 | 0: one winner and one effect each time |
| Six processes answer one request | FR-STO4 | 40 | 0: the accepted answer is the one on the disk |
| Histories of five processes | FR-STO5 | 120 | 0, by our check and by Porcupine |
| Changes of two processes that create and delete under the same ids, while two others purge | FR-STO10 | 9,961 | 0: no creation lost, no mark counted twice, none left |
| Pauses of two processes over one record | FR-STO10 | 3,906,084 | 0 that the model of the port does not explain |

Half of the kills fall just before or just after a chosen change of the stores, or around the
outside effect; the others fall at a random moment.

The pauses are played, not random: each of two processes stops before each of its calls to the file
system, others work meanwhile, then both go on, in either order, or die. Two processes, each with
one pause, are covered; a process that sleeps twice, or three that sleep, are only in the tests
named for them. `mkdir` of several levels counts as one call there: the sweeps of real processes
found a fault inside it, repaired since ([red evidence](m24-red-evidence.md)).

The same campaign must catch storages broken on purpose:

| Storage | Kills (40) | Resumes (10) | Answers (40) | Histories (40) refused by our check / by Porcupine |
|---|---|---|---|---|
| Answers before it writes | 2 | | | 40 / 40 |
| Writes under the final name | 28 | | | 40 / 40 |
| Looks, then writes | | 10 | 40 | 40 / 40 |
| Ignores the revision | | 10 | 13 | 26 / 26 |
| Gives stale reads | | | | 40 / 40 |
| Says that an accepted change was refused | | | | 40 / 40 |

A right storage that sometimes cannot tell passes: 0 of 120 histories refused. Our check and
Porcupine agree on each of the 480 histories; their models were written apart. The counts of the
broken storages change from one run to the next, because the processes race.

`scripts/porcupine/run.sh 120`, on the port (FR-STO1): 0 of 120 races refused for JSON. The first
version had 8, which is how a fault was found ([red evidence](m24-red-evidence.md)).

`scripts/faults/stores.json` plants 73 faults in the package, on the same commit: each is caught by a
test of the package, on Bun.

## For information

One save in JSON, the slowest of three runs on the same busy machine, not the measure of NFR-STO2 (which is taken at exit):

| Body | Saves | Median | 99th percentile |
|---|---|---|---|
| 20 KB | 500 | 1.5 ms | 3.4 ms |
| 1 MB | 100 | 2.9 ms | 24.1 ms |

## What this does not show

A killed process is not a power cut: the system still writes what it holds in memory. A test
checks the order of the flushes, and none cuts the power.
