# AGENTS.md — python

Rules for the Python implementation under `python/`, on top of the [root contract](../AGENTS.md). They come from [ADR 0018](../docs/decisions/0018-multi-language-ports.md) (sections 2 to 9); the TypeScript packages under `typescript/packages/` are the reference, and their tests at the spec pin are the specification.

## Layout

- `python/` is a uv workspace (`pyproject.toml`, `uv.lock`, `pyrightconfig.json`); its root is not a distribution. Each folder mirrors a folder of `typescript/packages/` and holds one distribution: `core/`, `testing/`, `provider-http/`, `tools/` (wave 1), `hitl/`, `rag/`, `evals/` and `otel/` (wave 2), then `context/`, `models/` and `governance/` (wave 3, M18), then `a2ui/`, `ag-ui/`, `mcp/` and `a2a/` (wave 4, M19), then `fastapi/` (M23), the counterpart of the plugin of `typescript/packages/elysia/`.
- A distribution has `pyproject.toml` (`uv_build`, `requires-python = ">=3.11"`, `license = "CECILL-C"`), `LICENSE` and `LICENSE.fr` (byte-identical copies of the root ones), `src/lugos/<name>/` with `__init__.py` and `py.typed`, and `tests/`. `lugos` is a PEP 420 namespace: there is no `src/lugos/__init__.py`.
- Layers keep the reference's names with a leading underscore (`_domain`, `_ports`, `_runtime`; `_mapping`, `_transport` in the provider). `__init__.py` re-exports the public API and lists it in `__all__`; nothing else is public.
- The eleven wave 1 to 3 distributions are published on PyPI as `lugos-<name>` (0.1.0, 8 to 10 Dec; decisions, 8 Dec, "Maintainer: PyPI names and version"); `fastapi` and the wave-4 packages are not published yet. A `lugos-*` requirement starts at the distribution's own version and is bounded to its 0.y series (`>=0.2.0.dev0,<0.3` while the tree carries the pre-release `0.2.0.dev0`; `scripts/lib/py-metadata.ts` holds the floor), and `scripts/test/py-metadata.test.ts` checks the metadata and the README each PyPI page shows. Only the maintainer publishes, from his machine ([docs/releasing.md](../docs/releasing.md#python-pypi)).

## The shared contract

- **JSON forms are the reference's.** camelCase keys, the same `type` tags, optional keys omitted when absent. Names inside Python are `snake_case` (`run_id`, `RunStarted`); the `*_to_json` and `*_from_json` functions are the only place where camelCase appears. They are written once, generically (`lugos/core/_domain/json.py`): a dataclass field `call_id` is the key `callId`; a class registered with `@tag` carries its tag where its declared type is a union of several dataclasses (or in a field marked `TAGGED`); a field is omitted when it holds `UNSET`, or holds `None` or `False` as its default; field metadata `wrap` writes a value inside an object (`endOutput.value`, `saved.point`).
- **Absent is not `null`.** Where the reference tells them apart (ADR 0018, section 3), a field holds `UNSET` when absent and `None` for JSON `null`. Every other optional field is `None` when absent, since the reference never writes `null` there.
- **Reading JSON** that is not one of the reference's forms (an unknown `type`, a malformed field) raises `LugosError` with the code `wire_invalid` (divergence D-2).
- **Canonical JSON** (`lugos.testing.canonical`) is the comparison across languages; it must equal `conformance/fixtures/jcs.json` byte for byte.
- Data is frozen, slotted, keyword-only dataclasses; `AgentEvent` is a union of one class per variant, consumed with `match`. Async is `asyncio` only.

## Dependencies

- **None at run time** outside lugos's own distributions, along the edges of `dependency-graph.json` but for `lugos-fastapi`, which requires FastAPI (ADR 0029, section 3; the `python` key lists it). `check-deps` reads each `pyproject.toml` and every import of `lugos.*` or of a third party. The protocol packages never depend on a web framework.
- Development tools are pinned in the root `pyproject.toml` and `uv.lock`: `coverage`, `ruff`, `uv_build`; `pyright` comes from the root `package.json`. Adding any other needs the maintainer's yes.
- Only `lugos/provider_http/_transport/stdlib.py`, `lugos/testing/_deny_network.py`, `testing/tests/support/network.py` and `provider-http/tests/support/loopback.py` (the loopback server of FR-LANG43) may import a network module such as `socket`, `ssl`, `http.client` or `http.server` (FR-LANG37; decisions, 4 Dec, "T5a merged", "M15 T7" and "M15 T9a").

## Tests

- Standard-library `unittest`, discovered under each distribution's `tests/` (`tests/__init__.py` in every folder). Every test class derives from `lugos.testing.OfflineTestCase` or `OfflineAsyncTestCase`, never from `unittest`'s directly (`check-deps`). The tests of every distribution, `core` included, may import those bases from `lugos.testing`, and only those; `core`'s tests otherwise keep their own doubles under `tests/support/`, as the reference's do.
- **Traceability.** A module that ports reference tests starts with `# Ports: <reference file>`, and each test's docstring starts with the reference entry's title, verbatim, wrapped over lines if needed (`check-parity` joins them). A module with no reference counterpart says `# Ports: none`; a title there starts with a criterion ID only when the test carries that criterion's *then* clause (`check-criteria` reads it for M15).
- Fixtures are read in place from `conformance/`, never copied. Expected values come from the reference's fixtures and tests, never from the code under test.
- Coverage: `core`, `tools`, `hitl`, `rag`, `evals`, `otel`, `context`, `models`, `governance`, `a2ui`, `ag-ui`, `mcp`, `a2a` and `fastapi` at least 90 % of lines and 85 % of branches on 3.11 (`PY_COVERED`).

## Commands

`scripts/ci-local.sh install` syncs `python/.venv` (3.11) and `python/.venv-3.14`; after a change to a `pyproject.toml`, run `uv lock --project python` in the uv image (it needs the network) and commit `uv.lock`. `py-check` runs ruff, the banned constructs (`typing.Any`, `typing.cast`, `# type: ignore`, `# pyright:` other than `strict`), pyright strict and `pyright --verifytypes` per distribution; `py-test` and `py-test-latest` run the suites and the README blocks tagged `python runnable`; `py-pack` builds the wheels offline and runs the usage tests against them installed. `check-usage` requires every `__all__` name to be used by a test under `tests/usage/` or excluded with a reason in `tests/usage/exclusions.json` (FR-LANG44); `check-api --python` compares `__all__`'s declarations with `python/api/<name>.pyi`; `faults python <name>` runs the fault catalogue. Sizes are reported by `bun run size` against `SIZE_TARGETS_PY`.
