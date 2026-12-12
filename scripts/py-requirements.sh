#!/bin/sh
# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Usage: scripts/py-requirements.sh <environment> [--offline] — installs into <environment> the
# third-party distributions the lugos packages require at run time, at the versions and hashes
# python/uv.lock holds (ADR 0029, section 9). `ci-local.sh install` runs it with the network, which
# fills the uv cache, and `py-pack` with --offline. Runs in the uv images, from the repository root.
set -eu

requirements=$(mktemp)
trap 'rm -f "$requirements"' EXIT
uv export -q --offline --locked --project python --all-packages --no-emit-workspace --no-dev -o "$requirements" >/dev/null
if grep -q '^[a-z]' "$requirements"; then
  uv pip install -q ${2:+"$2"} --require-hashes --python "$1/bin/python" -r "$requirements"
fi
