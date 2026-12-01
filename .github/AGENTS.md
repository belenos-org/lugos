# AGENTS.md — .github

Rules for the CI workflow, on top of the [root contract](../AGENTS.md).

- **CI runs the same stages as `scripts/ci-local.sh`**, nothing more: a gate that exists only in CI cannot be reproduced locally.
- **Actions are pinned by full commit SHA**, with the version in a comment; container images by digest, and their digests live only in `scripts/ci-local.sh`. `check-workflow` enforces it.
- **CI never publishes** and holds no provider key: live sessions and publication are the maintainer's, from his machine.
