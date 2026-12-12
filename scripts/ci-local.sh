#!/bin/sh
# SPDX-License-Identifier: CECILL-C
#
# Single definition of the lugos quality gates (ADR 0001, section 8).
# Every stage runs in a pinned container. Only `install`, `live` and `record-golden` have network access.
# Every stage that checks or tests the code builds first (ADR 0002, section 10),
# so a clean run never sees a stale dist/.
# `dco` reads the history with the host's git (the slim images have no git).
# `pin` checks the pin record against git (ADR 0020 §1): the Bun image lists the objects to read,
# the host's `git cat-file --batch` reads them, and the Bun image compares their hashes and meta
# with the record; `pin capture <commit>` writes the record of <commit> the same way.
# The tree is mounted with :z, the shared SELinux label, so that containers can run at once; :Z,
# a label private to one container, made two at once fail each other (EACCES).
# `live` is the live smoke test (ADR 0002, section 9): it has network access, needs
# SCW_SECRET_KEY in the caller's environment (ANTHROPIC_API_KEY for `live messages`), passes it
# by name only and is never part of `all`.
# `live` runs test/live/smoke.live.ts of provider-http; `live <case>` runs
# test/live/<case>.live.ts instead, for a case named in LIVE_CASES only (no arbitrary path).
# `record-golden` records the golden set once against the provider (M3 D-3), under the same rules.
#
# `test-node` runs Vitest with the coverage thresholds on the oldest supported Node (22);
# `test-node24` and `test-node26` run the same suite, without coverage, on the newer LTS lines.
# `pack` builds, writes the SBOMs and packs the archives into .pack/ in the Bun image, installs
# them in node_modules/.cache/lugos-pack/, then runs the smoke program on that install in the Bun
# image and in each Node image (ADR 0013, section 5). It prints the publish commands, never runs them.
# The Python stages (ADR 0018, section 8) run in the uv images: `install` also syncs python/.venv
# (3.11) and python/.venv-3.14 from python/uv.lock, with the uv cache in .cache/uv, and copies the
# pinned Bun binary to .cache/bin, which runs the stages' TypeScript there; `py-check` runs ruff,
# the banned-construct scan, pyright strict and pyright --verifytypes (which needs the venv's
# interpreter, hence the uv image), then its planted tests; `py-test` runs the suites on 3.11 with
# the coverage thresholds, `py-test-latest` on 3.14.
# The Rust stages (ADR 0018, section 8) run in two images built by `install` from
# scripts/containers/rust.Containerfile over the bases pinned below (1.85.1, the MSRV, and the
# current stable), each with rustfmt, clippy and llvm-tools; their tag carries the base's digest.
# `install` also runs `cargo fetch --locked` into .cache/cargo (CARGO_HOME) and writes the
# `cargo metadata` output the licence check reads, once rust/Cargo.toml exists; `rs-check` runs
# rustfmt, Clippy, the doctests, the API snapshots rust/api/ (from rustdoc JSON) and its planted
# tests, `rs-test` the tests with the coverage thresholds on 1.85.1, `rs-test-latest` the tests on
# the stable toolchain, `rs-pack` the crates packed and their usage tests run against the archives.
# `interop` (ADR 0018, sections 5 and 8) reruns only each language's run writers, which write
# conformance/out/<language>/runs/, then the reference resumes those records; a language with no
# run writer yet has nothing to resume. Then the sealed-store interop (ADR 0021, section 3): the
# reference, Python and Rust each seal an approval store, each language opens the other two's,
# and the reference opens both languages' and compares every opened record with the input.
# Last, the data corpus (ADR 0023, Q5): the run records and sealed stores each published release
# wrote, under conformance/corpus/ (scripts/corpus-write.ts writes them once, with the network),
# are read by the reference, then by Python and Rust (scripts/interop-corpus.ts). Then the
# protocol streams (ADR 0024, section 5): Python's AG-UI stream writer, then the official AG-UI
# client reads each stream (scripts/interop-protocols.ts).
#
# Usage: scripts/ci-local.sh [dco|pin [capture <commit>]|install|check|test-bun|test-node|test-node24|test-node26|py-check|py-test|py-test-latest|py-pack|faults <language> <name>|rs-check|rs-test|rs-test-latest|rs-pack|interop|pack|all|live [case]|record-golden]
#        (default: all; live cases: smoke (default), completion-tokens)
# Set CONTAINER=docker to use docker instead of podman.

set -eu

BUN_IMAGE='docker.io/oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643'
NODE_IMAGE='docker.io/library/node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb'
NODE24_IMAGE='docker.io/library/node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530'
NODE26_IMAGE='docker.io/library/node:26.13.1-bookworm-slim@sha256:0042e17d232a87a2cd485be1da7900fca4d10a4ad11b29e9285da1d2e54798c9'
UV311_IMAGE='ghcr.io/astral-sh/uv:0.13.12-python3.11-trixie-slim@sha256:2208c0f3acb103534133e2c9371fdfcbcd885ccb62197adf7b946a2404bbcf97'
UV314_IMAGE='ghcr.io/astral-sh/uv:0.13.12-python3.14-trixie-slim@sha256:43543ac0088cb17d2d690ee9a837bbabbdf4a7ca688789514390ef5839cb4401'
UV_OPTIONS='-e UV_CACHE_DIR=/app/.cache/uv -e UV_PYTHON_DOWNLOADS=never'
RUST_MSRV_IMAGE='docker.io/library/rust:1.85.1-slim@sha256:9f841bbe9e7d8e37ceb96ed907265a3a0df7f44e3737d0b100e7907a679acb36'
RUST_STABLE_IMAGE='docker.io/library/rust:1.100.1-slim@sha256:391b75c3f92c9be38199a8c5b93a4e05394f1b33e288aac99f327706f918a578'
# The derived images, built locally by `install`; the tag names the toolchain and the base's digest.
RUST_MSRV="localhost/lugos-rust:1.85.1-$(printf %s "$RUST_MSRV_IMAGE" | sed 's/.*@sha256://' | cut -c1-12)"
RUST_STABLE="localhost/lugos-rust:1.100.1-$(printf %s "$RUST_STABLE_IMAGE" | sed 's/.*@sha256://' | cut -c1-12)"
RUST_OPTIONS='-e CARGO_HOME=/app/.cache/cargo -e CARGO_TERM_COLOR=never'
CONTAINER="${CONTAINER:-podman}"
ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)

# run <container options> <image> <command...>
# The engine gets no copy of the lock's descriptor (9>&-), so that no process it leaves behind
# holds the lock.
run() {
  options=$1
  image=$2
  shift 2
  # shellcheck disable=SC2086 # options are split on purpose; empty options expand to nothing
  "$CONTAINER" run --rm $options -e DO_NOT_TRACK=1 -e NO_COLOR -v "$ROOT:/app:z" -w /app "$image" "$@" 9>&-
}

# lock: one run of this script per tree at a time (lugos-270), since two runs on one tree break
# each other through dist/ and .cache/. The lock is flock(1) on a file named after the tree's
# physical path, in $XDG_RUNTIME_DIR (else $TMPDIR, else /tmp): not in the tree, which the
# containers mount, so that a test of this script inside a stage never meets its own run's lock.
# The kernel releases it when the last process holding it ends, even after kill -9. A second run
# fails at once with status 75, naming the running PID and its start time; LUGOS_CI_WAIT=1 makes
# it wait instead. The stages of the run that holds it (`self`) inherit LUGOS_CI_LOCKED and skip it.
lock() {
  if [ -n "${LUGOS_CI_LOCKED:-}" ]; then return 0; fi
  lock_tree=$(CDPATH='' cd -- "$ROOT" && pwd -P)
  lock_file="${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}/lugos-ci-local-$(printf %s "$lock_tree" | cksum | cut -d' ' -f1).lock"
  exec 9>>"$lock_file"
  if ! flock -n 9; then
    lock_holder=$(cat "$lock_file" 2>/dev/null)
    if [ "${LUGOS_CI_WAIT:-}" = 1 ]; then
      echo "ci-local: waiting for the run on $lock_tree (${lock_holder:-unknown holder})" >&2
      flock 9
    else
      echo "ci-local: another run holds $lock_tree (${lock_holder:-unknown holder}); wait for it to end, or set LUGOS_CI_WAIT=1 to queue behind it" >&2
      exit 75
    fi
  fi
  printf 'pid %s, started %s\n' "$$" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$lock_file"
  LUGOS_CI_LOCKED=$lock_file
  export LUGOS_CI_LOCKED
}

stage() {
  printf '\n==> %s\n' "$1"
}

# self <stage>: runs one stage as its own invocation of this script, so that `set -e` holds inside
# it (an `&&` list ignores it, which hid a failing first command of a stage). LUGOS_CI_SELF
# replaces the script in its tests.
self() {
  "${LUGOS_CI_SELF:-$ROOT/scripts/ci-local.sh}" "$@"
}

# timed <lane> <stage>: runs the stage through `self` and appends its lane, verdict, start and end
# to $ALL_TMP/timings, which `all` prints as a table once it ends; `-` is the lane of the stages
# that run alone.
timed() {
  timed_start=$(date +%s.%N)
  timed_status=0
  self "$2" || timed_status=$?
  timed_verdict=ok
  if [ "$timed_status" -ne 0 ]; then timed_verdict=failed; fi
  printf '%s %s %s %s %s\n' "$2" "$1" "$timed_verdict" "$timed_start" "$(date +%s.%N)" >>"$ALL_TMP/timings"
  return "$timed_status"
}

# lane <name> <stage>...: runs the stages one after the other, until one fails, into a log of its own.
lane() {
  lane_name=$1
  shift
  for lane_stage in "$@"; do
    timed "$lane_name" "$lane_stage" || return 1
  done >"$ALL_TMP/$lane_name.log" 2>&1
}

# all: dco, pin, install and check in order; then three lanes at once, each in its own order and
# each with its own caches (node: dist/; python: the environments; rust: rust/target/); then
# interop and pack, which read every language. `check` runs first since it lists the git-ignored
# paths before scanning the tree, which the lanes write into. Whatever the verdict, it ends with
# the seconds of each stage it ran, of each lane and of the whole.
all() {
  ALL_TMP=$(mktemp -d "${TMPDIR:-/tmp}/lugos-ci-all.XXXXXX")
  all_start=$(date +%s.%N)
  all_status=0
  all_stages || all_status=$?
  timing_table "$all_start" "$(date +%s.%N)"
  rm -rf "$ALL_TMP"
  return "$all_status"
}

# timing_table <start> <end>: the stages in the order they started, then the lanes and the whole.
timing_table() {
  stage timing
  LC_ALL=C sort -k4,4n "$ALL_TMP/timings" | awk -v start="$1" -v end="$2" '
    BEGIN { printf "%-16s %-7s %-7s %s\n", "stage", "lane", "verdict", "seconds" }
    {
      printf "%-16s %-7s %-7s %.1f\n", $1, $2, $3, $5 - $4
      if ($2 != "-") {
        if (!($2 in first) || $4 < first[$2]) first[$2] = $4
        if ($5 > last[$2]) last[$2] = $5
      }
    }
    END {
      split("node python rust", lanes, " ")
      for (i = 1; i <= 3; i++) if (lanes[i] in first) printf "lane %-27s %.1f\n", lanes[i], last[lanes[i]] - first[lanes[i]]
      printf "%-32s %.1f\n", "all", end - start
    }'
}

all_stages() {
  timed - dco && timed - pin && timed - install && timed - check || return 1
  lane node test-bun test-node test-node24 test-node26 &
  lanes="node:$!"
  lane python py-check py-test py-test-latest py-pack &
  lanes="$lanes python:$!"
  lane rust rs-check rs-test rs-test-latest rs-pack &
  lanes="$lanes rust:$!"
  failed=''
  for entry in $lanes; do
    name=${entry%%:*}
    lane_status=0
    wait "${entry#*:}" || lane_status=$?
    cat "$ALL_TMP/$name.log"
    if [ "$lane_status" -ne 0 ]; then failed="$failed $name"; fi
  done
  if [ -n "$failed" ]; then
    echo "all: failed lanes:$failed" >&2
    return 1
  fi
  timed - interop && timed - pack
}

dco() {
  stage dco
  git -C "$ROOT" log --no-merges --format='%H%x00%B%x1e' HEAD |
    run '-i --network=none' "$BUN_IMAGE" bun scripts/check-dco.ts
}

# pin [capture <commit>]: only `git cat-file --batch` runs on the host.
pin() {
  if [ "${1:-}" = capture ]; then
    stage "pin capture ${2:?name a commit}"
    requests=$(run --network=none "$BUN_IMAGE" bun scripts/pin-record.ts requests "$2")
    printf '%s\n' "$requests" | git -C "$ROOT" cat-file --batch |
      run '-i --network=none' "$BUN_IMAGE" bun scripts/pin-record.ts capture "$2"
    return
  fi
  stage pin
  requests=$(run --network=none "$BUN_IMAGE" bun scripts/pin-record.ts requests)
  printf '%s\n' "$requests" | git -C "$ROOT" cat-file --batch |
    run '-i --network=none' "$BUN_IMAGE" bun scripts/pin-record.ts verify
}

install() {
  stage install
  run '' "$BUN_IMAGE" bun install --frozen-lockfile
  run '' "$BUN_IMAGE" sh -c 'mkdir -p .cache/bin && cp /usr/local/bin/bun .cache/bin/bun'
  run "$UV_OPTIONS" "$UV311_IMAGE" uv sync --locked --project python --python 3.11
  run "$UV_OPTIONS -e UV_PROJECT_ENVIRONMENT=/app/python/.venv-3.14" "$UV314_IMAGE" \
    uv sync --locked --project python --python 3.14
  # The third-party distributions again, into a thrown-away environment: py-pack installs them
  # offline from the uv cache this fills (ADR 0029, section 9).
  for image in "$UV311_IMAGE" "$UV314_IMAGE"; do
    run "$UV_OPTIONS" "$image" sh -c 'uv venv -q --python python3 /tmp/venv && scripts/py-requirements.sh /tmp/venv'
  done
  "$CONTAINER" build -q -t "$RUST_MSRV" --build-arg BASE="$RUST_MSRV_IMAGE" --build-arg TOOLCHAIN=1.85.1 \
    -f "$ROOT/scripts/containers/rust.Containerfile" "$ROOT/scripts/containers" 9>&-
  "$CONTAINER" build -q -t "$RUST_STABLE" --build-arg BASE="$RUST_STABLE_IMAGE" --build-arg TOOLCHAIN=1.100.1 \
    -f "$ROOT/scripts/containers/rust.Containerfile" "$ROOT/scripts/containers" 9>&-
  # Both toolchains read the same cache; the metadata is written offline, as the stages would.
  for image in "$RUST_MSRV" "$RUST_STABLE"; do
    run "$RUST_OPTIONS" "$image" sh -c \
      'if [ -f rust/Cargo.toml ]; then cargo fetch --locked --manifest-path rust/Cargo.toml; fi'
  done
  run "$RUST_OPTIONS --network=none" "$RUST_MSRV" sh -c 'rm -f .cache/rust/metadata.json .cache/rust/metadata-all-features.json
    if [ -f rust/Cargo.toml ]; then mkdir -p .cache/rust && cargo metadata --offline --locked \
      --format-version 1 --manifest-path rust/Cargo.toml > .cache/rust/metadata.json &&
      cargo metadata --offline --locked --all-features --format-version 1 \
      --manifest-path rust/Cargo.toml > .cache/rust/metadata-all-features.json; fi'
}

check() {
  stage check
  # check-spdx skips what git ignores; the images have no git, so the host lists those paths.
  LUGOS_GIT_IGNORED=$(git -C "$ROOT" ls-files --others --ignored --exclude-standard --directory)
  export LUGOS_GIT_IGNORED
  run '--network=none -e LUGOS_GIT_IGNORED' "$BUN_IMAGE" bun run check
}

test_bun() {
  stage test-bun
  run --network=none "$BUN_IMAGE" sh -c 'bun scripts/build.ts && bun test'
}

test_node() {
  stage test-node
  run --network=none "$NODE_IMAGE" sh -c 'node scripts/build.ts && node node_modules/vitest/vitest.mjs run --coverage'
}

# test_node_latest <stage> <image>: the same suite on a newer Node line; coverage is measured on 22 only.
test_node_latest() {
  stage "$1"
  run --network=none "$2" sh -c 'node scripts/build.ts && node node_modules/vitest/vitest.mjs run'
}

# pack: the archives as npm would install them, on every supported runtime (FR-PK4, NFR-4), and
# the usage tests run against them (FR-USE6).
pack() {
  stage pack
  run --network=none "$BUN_IMAGE" sh -c 'bun scripts/pack.ts && bun scripts/test/pack/smoke.ts && bun scripts/test/pack/usage.ts install && bun scripts/test/pack/usage.ts run'
  for image in "$NODE_IMAGE" "$NODE24_IMAGE" "$NODE26_IMAGE"; do
    run --network=none "$image" sh -c 'node scripts/test/pack/smoke.ts && node scripts/test/pack/usage.ts run'
  done
}

# The Python stages (ADR 0018, section 8), with no network.
py_check() {
  stage py-check
  run --network=none "$UV311_IMAGE" sh -c \
    '.cache/bin/bun scripts/check-python.ts && .cache/bin/bun test ./scripts/test/python-tools.check.ts &&
      .cache/bin/bun scripts/check-api.ts --python && .cache/bin/bun test ./scripts/test/python-api.check.ts \
      ./scripts/test/python-readme.check.ts && .cache/bin/bun test ./scripts/test/m20-python.check.ts'
}

py_test() {
  stage py-test
  run --network=none "$UV311_IMAGE" .cache/bin/bun scripts/py-test.ts --coverage
}

py_test_latest() {
  stage py-test-latest
  run --network=none "$UV314_IMAGE" .cache/bin/bun scripts/py-test.ts --env .venv-3.14
}

# faults <language> <name> (FR-LANG39; ADR 0018, section 10): plants each fault of
# scripts/faults/<language>/<name>.json alone, runs the package's tests in the language's image and
# writes docs/context/usage/m15-faults-<language>-<name>.json. The Python runner plants in a copy
# of the package source under .cache/, never in the tree; the Rust runner edits the tree in place and
# restores the source, so run it alone. It is not part of `all`.
faults() {
  stage "faults ${1:-} ${2:-}"
  case "${1:-}" in
    python)
      run "$UV_OPTIONS --network=none" "$UV311_IMAGE" .cache/bin/bun scripts/faults-python.ts "${2:?name a package}" \
        --out "docs/context/usage/m15-faults-python-$2.json"
      ;;
    rust)
      run "$RUST_OPTIONS --network=none" "$RUST_MSRV" .cache/bin/bun scripts/faults-rust.ts "${2:?name a crate}" \
        --out "docs/context/usage/m15-faults-rust-$2.json"
      ;;
    *)
      echo "faults: name a language and a package, for example: faults python core or faults rust core" >&2
      exit 2
      ;;
  esac
}

# py-pack: the wheels built offline from the uv cache, inspected, installed into a fresh virtual
# environment and checked by the usage tests, on 3.11 and 3.14 (FR-LANG17). Each wheel gets its
# SBOM first; the planted tests of that step need Python (ADR 0018, amendment of 2026-12-08).
py_pack() {
  stage py-pack
  run "$UV_OPTIONS --network=none" "$UV311_IMAGE" .cache/bin/bun test ./scripts/test/wheel-sbom.check.ts
  run "$UV_OPTIONS --network=none" "$UV311_IMAGE" .cache/bin/bun scripts/py-pack.ts 3.11
  run "$UV_OPTIONS --network=none" "$UV314_IMAGE" .cache/bin/bun scripts/py-pack.ts 3.14
}

# The Rust stages (ADR 0018, section 8), with no network: the derived images, the cargo cache
# that `install` filled, and the pinned Bun binary for the TypeScript around the tools.
rs_check() {
  stage rs-check
  run "$RUST_OPTIONS --network=none" "$RUST_MSRV" sh -c \
    '.cache/bin/bun scripts/check-rust.ts && .cache/bin/bun scripts/check-api.ts --rust &&
      .cache/bin/bun test ./scripts/test/rust-tools.check.ts && .cache/bin/bun test ./scripts/test/m20-rust.check.ts'
}

rs_test() {
  stage rs-test
  run "$RUST_OPTIONS --network=none" "$RUST_MSRV" sh -c \
    'rustc --version && .cache/bin/bun scripts/rs-test.ts --coverage'
}

rs_test_latest() {
  stage rs-test-latest
  run "$RUST_OPTIONS --network=none" "$RUST_STABLE" sh -c \
    'rustc --version && .cache/bin/bun scripts/rs-test.ts'
}

# rs-pack (FR-LANG29): the four crates packed and verified by `cargo package --workspace` in the
# stable image, read back, unpacked, and their usage tests run against the packaged crates. It
# publishes nothing.
rs_pack() {
  stage rs-pack
  run "$RUST_OPTIONS --network=none" "$RUST_STABLE" sh -c \
    'cargo --version && .cache/bin/bun scripts/rs-pack.ts'
}

# interop: the run writers in their images, then the reference reads and resumes their records.
interop() {
  stage interop
  run --network=none "$UV311_IMAGE" .cache/bin/bun scripts/interop-write.ts python
  run "$RUST_OPTIONS --network=none" "$RUST_MSRV" .cache/bin/bun scripts/interop-write.ts rust
  run --network=none "$BUN_IMAGE" sh -c 'bun scripts/build.ts &&
    LUGOS_CONFORMANCE_FROM=python bun scripts/conformance/interop.ts &&
    LUGOS_CONFORMANCE_FROM=rust bun scripts/conformance/interop.ts'
  # The sealed-store interop (ADR 0021, section 3): every party seals, then each opens the others'.
  run --network=none "$BUN_IMAGE" bun scripts/interop-sealed.ts seal reference
  run --network=none "$UV311_IMAGE" .cache/bin/bun scripts/interop-sealed.ts seal python
  run "$RUST_OPTIONS --network=none" "$RUST_MSRV" .cache/bin/bun scripts/interop-sealed.ts seal rust
  run --network=none "$UV311_IMAGE" .cache/bin/bun scripts/interop-sealed.ts open python
  run "$RUST_OPTIONS --network=none" "$RUST_MSRV" .cache/bin/bun scripts/interop-sealed.ts open rust
  run --network=none "$BUN_IMAGE" bun scripts/interop-sealed.ts check
  # The data corpus (ADR 0023, Q5): what each published release wrote, read by every language.
  run --network=none "$BUN_IMAGE" bun scripts/interop-corpus.ts reference
  run --network=none "$UV311_IMAGE" .cache/bin/bun scripts/interop-corpus.ts python
  run "$RUST_OPTIONS --network=none" "$RUST_MSRV" .cache/bin/bun scripts/interop-corpus.ts rust
  # The protocol streams (ADR 0024, section 5): Python's AG-UI streams, read by the official client.
  run --network=none "$UV311_IMAGE" .cache/bin/bun scripts/interop-protocols.ts write python
  run --network=none "$BUN_IMAGE" bun scripts/interop-protocols.ts check
}

LIVE_DIR='./typescript/packages/provider-http/test/live'
LIVE_CASES='smoke completion-tokens responses reasoning messages'

# live [case]: the case file and the folder its cassettes go to, from the allow-list only.
live() {
  case "${1:-smoke}" in
    smoke) LIVE_TEST="$LIVE_DIR/smoke.live.ts" LIVE_CASSETTES='typescript/packages/provider-http/test/cassettes/live' ;;
    completion-tokens) LIVE_TEST="$LIVE_DIR/completion-tokens.live.ts" LIVE_CASSETTES='typescript/packages/provider-http/test/cassettes/live-m4' ;;
    responses) LIVE_TEST="$LIVE_DIR/responses.live.ts" LIVE_CASSETTES='typescript/packages/provider-http/test/cassettes/live-m7' ;;
    reasoning) LIVE_TEST="$LIVE_DIR/reasoning.live.ts" LIVE_CASSETTES='typescript/packages/provider-http/test/cassettes/live-m8/reasoning' ;;
    messages) LIVE_TEST="$LIVE_DIR/messages.live.ts" LIVE_CASSETTES='typescript/packages/provider-http/test/cassettes/live-m8/messages' ;;
    *)
      echo "unknown live case: $1 (expected one of: $LIVE_CASES)" >&2
      exit 2
      ;;
  esac
  stage "live ${1:-smoke}"
  # `-e NAME` without a value copies the variable from this environment: no value on the
  # command line, in the process list or on disk.
  if [ "${1:-}" = messages ]; then
    need_key "live messages" ANTHROPIC_API_KEY 'Anthropic API key'
    options='-e ANTHROPIC_API_KEY'
    for name in LUGOS_LIVE_MESSAGES_MODEL LUGOS_LIVE_MESSAGES_BASE_URL; do
      if [ -n "$(eval "printf %s \"\${$name:-}\"")" ]; then options="$options -e $name"; fi
    done
  else
    need_key "live${1:+ $1}"
    options='-e SCW_SECRET_KEY'
    if [ -n "${SCW_PROJECT_ID:-}" ]; then options="$options -e SCW_PROJECT_ID"; fi
    if [ -n "${LUGOS_LIVE_BASE_URL:-}" ]; then options="$options -e LUGOS_LIVE_BASE_URL"; fi
  fi
  # bunfig.live.toml has no preload: the suite-wide denyNetwork would refuse every request.
  # A failed case still writes its cassettes, so the summary prints either way.
  status=0
  run "$options" "$BUN_IMAGE" sh -c \
    "bun scripts/build.ts && bun --config=./bunfig.live.toml test --timeout 120000 $LIVE_TEST" ||
    status=$?
  printf '\nlive: cassettes and observations.json written under %s/\n' "$LIVE_CASSETTES"
  echo 'live: next, run "scripts/ci-local.sh check" (secret scan of the cassettes) before committing them.'
  return "$status"
}

RECORD_GOLDEN='./typescript/examples/golden-live/record.live.ts'
GOLDEN_LIVE='typescript/examples/golden-live'

# need_key <label> [variable] [what]: reads the provider key without echo when it is not in the
# environment and a terminal is attached; the key lives only in this process and the container it
# starts. The variable defaults to SCW_SECRET_KEY.
need_key() {
  key_var="${2:-SCW_SECRET_KEY}"
  key_what="${3:-Scaleway secret key}"
  if [ -z "$(eval "printf %s \"\${$key_var:-}\"")" ] && [ -t 0 ]; then
    printf '%s: %s (input hidden, then Enter): ' "$1" "$key_what" >&2
    trap 'stty echo 2>/dev/null' EXIT INT TERM
    stty -echo
    IFS= read -r key_value || true
    stty echo
    printf '\n' >&2
    eval "$key_var=\$key_value"
    export "${key_var?}"
    unset key_value
  fi
  if [ -z "$(eval "printf %s \"\${$key_var:-}\"")" ]; then
    echo "$1: no key. Run scripts/ci-local.sh $1 in a terminal and paste the key at the prompt, or export $key_var first." >&2
    exit 2
  fi
}

record_golden() {
  stage record-golden
  need_key record-golden
  # As in `live`: variables passed by name only, and bunfig.live.toml, without denyNetwork.
  options='-e SCW_SECRET_KEY'
  if [ -n "${SCW_PROJECT_ID:-}" ]; then options="$options -e SCW_PROJECT_ID"; fi
  if [ -n "${LUGOS_LIVE_BASE_URL:-}" ]; then options="$options -e LUGOS_LIVE_BASE_URL"; fi
  # report.json is then formatted as Biome expects (Biome collapses JSON.stringify's short arrays).
  status=0
  run "$options" "$BUN_IMAGE" sh -c \
    "bun scripts/build.ts && bun --config=./bunfig.live.toml $RECORD_GOLDEN; s=\$?; bunx biome format --write $GOLDEN_LIVE/report.json >/dev/null 2>&1; exit \$s" ||
    status=$?
  printf '\nrecord-golden: cassettes and report.json written under %s/\n' "$GOLDEN_LIVE"
  echo 'record-golden: next, run "scripts/ci-local.sh check" (secret scan of the cassettes) before committing them.'
  return "$status"
}

# Every stage takes the lock but `dco` and `pin` (without `capture`), which only read.
case "${1:-all} ${2:-}" in
  'dco '* | 'pin ') ;;
  *) lock ;;
esac

case "${1:-all}" in
  dco) dco ;;
  pin) pin "${2:-}" "${3:-}" ;;
  install) install ;;
  check) check ;;
  test-bun) test_bun ;;
  test-node) test_node ;;
  test-node24) test_node_latest test-node24 "$NODE24_IMAGE" ;;
  test-node26) test_node_latest test-node26 "$NODE26_IMAGE" ;;
  py-check) py_check ;;
  py-test) py_test ;;
  py-test-latest) py_test_latest ;;
  py-pack) py_pack ;;
  faults) faults "${2:-}" "${3:-}" ;;
  rs-check) rs_check ;;
  rs-test) rs_test ;;
  rs-test-latest) rs_test_latest ;;
  rs-pack) rs_pack ;;
  interop) interop ;;
  pack) pack ;;
  all) all ;;
  live) live "${2:-}" ;;
  record-golden) record_golden ;;
  *)
    echo "unknown stage: $1 (expected dco, pin, install, check, test-bun, test-node, test-node24, test-node26, py-check, py-test, py-test-latest, py-pack, faults, rs-check, rs-test, rs-test-latest, rs-pack, interop, pack, all, live or record-golden)" >&2
    exit 2
    ;;
esac
