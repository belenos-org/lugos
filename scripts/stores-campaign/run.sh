#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# The full campaign of M24 (FR-STO3 to FR-STO5, FR-STO10) on one storage of @lugos/stores:
# scripts/stores-campaign/run.sh [storage], json by default. It kills processes, races them, and
# has Porcupine judge their histories beside our own check. Not a stage of ci-local.sh, which runs
# a short version: building the checker needs the network (one Go module, pinned by go.sum). The
# packages must be built: scripts/ci-local.sh build. The results are recorded in
# docs/context/usage/m24-campaign.md.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
CONTAINER="${CONTAINER:-podman}"
GO_IMAGE=$(sed -n "s/^GO_IMAGE='\(.*\)'$/\1/p" "$ROOT/scripts/porcupine/run.sh")
BUN_IMAGE=$(sed -n "s/^BUN_IMAGE='\(.*\)'$/\1/p" "$ROOT/scripts/ci-local.sh")
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir "$WORK/bin" "$WORK/campaign"

# A volume of the container, not a temporary file system in memory: flushes must reach a disk. Only
# the played pauses, some millions, run in memory.
bun() {
  "$CONTAINER" run --rm --init --network=none --tmpfs /pauses:size=2g -v "$ROOT:/app:ro,z" -v "$WORK/campaign:/campaign:z" \
    -w /app "$BUN_IMAGE" bun scripts/stores-campaign/campaign.ts "$@"
}

"$CONTAINER" run --rm -e CGO_ENABLED=0 -v "$ROOT/scripts/porcupine:/src:ro,z" -v "$WORK/bin:/bin-out:z" \
  -w /src "$GO_IMAGE" go build -mod=readonly -buildvcs=false -o /bin-out/judge .
bun run /campaign "${1:-json}"
"$CONTAINER" run --rm --network=none -v "$WORK/bin:/judge:ro,z" -v "$WORK/campaign:/races:ro,z" \
  "$GO_IMAGE" /judge/judge stores /races/histories >"$WORK/judged.jsonl"
mv "$WORK/judged.jsonl" "$WORK/campaign/porcupine.jsonl"
bun compare /campaign
