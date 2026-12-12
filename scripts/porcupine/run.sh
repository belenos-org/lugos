#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Judges the storage races of M24 (FR-STO1) with Porcupine and compares it with our own check:
# scripts/porcupine/run.sh [races per storage]. Not a stage of ci-local.sh: building the checker
# needs the network (one Go module, pinned by go.sum). Recording and judging run without it.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
CONTAINER="${CONTAINER:-podman}"
GO_IMAGE='docker.io/library/golang:1.25.10@sha256:f7c6f0bf2d22b0b840d2b4956466b155532de36351056eaba6ea5e1aa458dc3b'
BUN_IMAGE=$(sed -n "s/^BUN_IMAGE='\(.*\)'$/\1/p" "$ROOT/scripts/ci-local.sh")
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir "$WORK/bin" "$WORK/races"

bun() {
  "$CONTAINER" run --rm --network=none -v "$ROOT:/app:ro,z" -v "$WORK/races:/races:z" -w /app \
    "$BUN_IMAGE" bun scripts/porcupine/histories.ts "$@"
}

"$CONTAINER" run --rm -e CGO_ENABLED=0 -v "$ROOT/scripts/porcupine:/src:ro,z" -v "$WORK/bin:/bin-out:z" \
  -w /src "$GO_IMAGE" go build -mod=readonly -buildvcs=false -o /bin-out/judge .
bun record /races "${1:-120}"
"$CONTAINER" run --rm --network=none -v "$WORK/bin:/judge:ro,z" -v "$WORK/races:/races:ro,z" \
  "$GO_IMAGE" /judge/judge storage /races >"$WORK/races.jsonl"
mv "$WORK/races.jsonl" "$WORK/races/porcupine.jsonl"
bun compare /races
