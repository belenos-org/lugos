# Changelog: lugos in Python

The `lugos-*` distributions on PyPI share one version ([versioning](../docs/versioning.md#python-and-rust)). Each section names the conformance pin the version follows and its parity counts, as [ADR 0023](../docs/decisions/0023-multi-language-release-policy.md) §2 asks; between releases the repository carries the next version's pre-release, which is not on PyPI.

## Unreleased (next: 0.2.0)

The repository still numbers the distributions 0.1.0, although its code is ahead of the registry's 0.1.0: the move to `0.2.0.dev0` waits for the maintainer's leave to amend `scripts/test/sbom-ports.test.ts`, which the pin record covers, so that it reads the Python version from the manifests and accepts a pre-release workspace version (`lugos-9tm.12`).

Follows the reference at `e05aa52f`; 996 of 1003 reference entries ported ([parity map](../conformance/parity/python.md)), divergences D-49 and D-53 ([compatibility](../docs/compatibility.md)).

- **Added: the protocol ports** (milestone M19, [ADR 0024](../docs/decisions/0024-python-protocol-ports.md)): `lugos-a2ui`, `lugos-ag-ui` (with its router and an ASGI application), `lugos-mcp` and `lugos-a2a`, installed from the repository until they reach PyPI.
- **Added: images, files and tool content** (milestone M21, [ADR 0026](../docs/decisions/0026-media-ports-python-rust.md)): `lugos.core` gains `ImagePart`, `FilePart`, `Attached`, `ContentPart`, `RunInput`, `ToolContent`, `tool_content`, `is_tool_content` and `MEDIA_TOKENS`; a run, its record and the provider's bodies carry them. Python 0.1.0 refuses a record that holds them.
- **Added: time limits** (`lugos-9tm.8`): `timeout_signal` in `lugos.core`; a `signal` for `connect_mcp` and `connect_a2a` (divergence D-57); `timeout_ms` and `idle_timeout_ms` for `http_provider`, with no default limit.
- **Changed:** every `lugos-*` requirement must start at the distribution's own version (`scripts/lib/py-metadata.ts`), so that once the tree moves to `0.2.0.dev0` a package never accepts the PyPI 0.1.0 of a sibling, which lacks names it imports.

## 0.1.0 (8 to 10 December 2026)

Follows the reference at `91128970`; the parity map of commit `91128970`, which the release was built from, reads 815 of 819 reference entries ported. The first release: the eleven distributions of waves 1 to 3 (`lugos-core`, `lugos-testing`, `lugos-provider-http`, `lugos-tools`, `lugos-hitl`, `lugos-rag`, `lugos-evals`, `lugos-otel`, `lugos-context`, `lugos-models`, `lugos-governance`), with no SBOM in the wheels (decisions, 8 Dec, "Maintainer: no SBOM for Python 0.1.0") and no `Conformance` project URL.
