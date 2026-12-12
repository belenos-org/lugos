# Releasing

Only the maintainer publishes, from his own machine, with two-factor authentication. CI never publishes, and `check` fails if any workflow, package script, shell script or script spawn would (`scripts/check-publish.ts`). `changeset publish` is never used: it does not rewrite `workspace:` ranges under Bun. The design is [ADR 0013](decisions/0013-one-point-zero.md), section 7.

The 16 packages form one fixed version group: they are versioned, packed and published together. The archives published are exactly the files the `pack` stage built and tested, checked by their SHA-256 sums.

## Every release, in every language

ADR 0023 sets one checklist for npm, PyPI and crates.io. Each language keeps its own version line until the joint 1.0.0 ([versioning](versioning.md#python-and-rust)):

1. The release commit is on `main` and pushed, and `scripts/ci-local.sh all` prints `0` there.
2. Each Python or Rust package declares the conformance pin it follows, equal to `conformance/pin.json`. `bun scripts/compatibility.ts --write` sets it; the `check`, `py-pack` and `rs-pack` stages refuse any other. [docs/compatibility.md](compatibility.md) shows the version, pin, parity and divergences.
3. Each archive carries its SBOM.
4. A dry run passes: `npm pack` and the `pack` stage, `twine check`, or `cargo publish --dry-run`.
5. The token is scoped to the lugos packages and read from `~/.config/lugos/` into one command's environment, never printed. The account and registry are the ones intended.
6. After the upload, the release is checked in an empty project with the registry's own installer.
7. A broken release is yanked or deprecated and fixed forward with a new version; a published version is never replaced.
8. `docs/context/decisions.md` records the release, its pin and anything that went wrong.
9. Before any upload, the release-mode preflight passes for the language: `git tag --list | podman run -i --rm -v "$PWD:/app:Z" -w /app "$BUN_IMAGE" bun scripts/release-preflight.ts <typescript|python|rust>`, with the network (`BUN_IMAGE` as in [1. Version](#1-version)). It refuses a pre-release number, a version `RELEASES` records or a git tag holds (`v<version>`, `python-v<version>`, `rust-v<version>`), pending changesets for TypeScript, and a version that npm, PyPI or crates.io already lists for any package of the release, which it reads without credentials (`scripts/lib/release-preflight.ts`). It runs only here, never in `scripts/ci-local.sh`: its tests use fixtures.
10. Right after a Python or Rust release, the tree moves to the next version's pre-release (Python `0.3.0.dev0`, Rust `0.3.0-dev` after 0.2.0) and its changelog opens a section for it ([versioning](versioning.md#python-and-rust)), so that the number of a published release never names changed code; `scripts/test/release-truth.test.ts` fails while the tree carries a version `RELEASES` records.
11. The release joins the data corpus (ADR 0023, Q5): add it to `RELEASES` in `scripts/lib/corpus.ts` with the pin its artifacts declare (`docs/compatibility.md` shows that pin for the release after later pin moves), run `scripts/corpus-write.ts` for it as its header shows (with the network: it installs the release from the registry), then `bun scripts/compatibility.ts --write`, and commit `conformance/corpus/<release>/` once `scripts/ci-local.sh all` prints `0`.

## Before you start

- The milestone is accepted, `main` is clean, and its commits are pushed.
- Your identity and the registry are the ones you mean (this machine also holds work identities):

  ```sh
  npm whoami                      # your personal npm account
  npm config get registry         # https://registry.npmjs.org/
  npm org ls lugos                # you are an owner of the @lugos organisation
  npm profile get                 # "two-factor auth" reads auth-and-writes
  ```

## 1. Version

On the host, which has git and Node 22 or later (the changelog generator reads the commits that added each changeset; the pinned images have no git):

```sh
node_modules/.bin/changeset version
```

Before 1.0.0, write each changeset one level lower than the table of [docs/versioning.md](versioning.md) says (a breaking change is `minor`, anything else `patch`); the fixed group then stays on the 0.9 line until a breaking change.

Check the result before going on:

- every `typescript/packages/*/package.json` reads the new version (0.9.0 for the first release), and internal dependencies stay `workspace:*`;
- each package has a `CHANGELOG.md` whose new section lists the changesets that were pending;
- `.changeset/` holds only `config.json` and `README.md`.

The lockfile records each workspace's version, so refresh it in the pinned Bun image (the image and its digest are `BUN_IMAGE` in `scripts/ci-local.sh`):

```sh
BUN_IMAGE=$(grep '^BUN_IMAGE=' scripts/ci-local.sh | cut -d"'" -f2)
podman run --rm -v "$PWD:/app:Z" -w /app "$BUN_IMAGE" bun install
```

Then run the preflight, which refuses a version already tagged, recorded or on npm, or changesets still pending:

```sh
git tag --list | podman run -i --rm -v "$PWD:/app:Z" -w /app "$BUN_IMAGE" bun scripts/release-preflight.ts typescript
```

Commit the versions, changelogs and lockfile with `git commit -s`.

## 2. Build, pack and test the archives

```sh
scripts/ci-local.sh all > /tmp/all.log 2>&1; echo $?
```

It must print `0`. Its last stage, `pack`, builds the packages, writes each `sbom.cdx.json`, packs the 16 archives into `.pack/` with `.pack/SHA256SUMS`, checks every archive (licence texts, README, SBOM, built code, no test file, no `workspace:` range, `@lugos/*` dependencies pinned to the release's version), installs them as npm would, and runs the smoke program on Bun and on Node 22, 24 and 26. It ends by printing the publish commands in dependency order, core first, each with its archive's SHA-256 sum.

Do not rebuild or repack after this run: the files in `.pack/` are the tested ones.

## 3. Publish

Check the sums, then publish each archive in the printed order:

```sh
(cd .pack && sha256sum -c SHA256SUMS)
npm publish .pack/lugos-core-0.9.0.tgz --access public
# … then each archive in the order pack.ts printed
```

`npm publish` asks for your one-time password. If a publish fails halfway, fix the cause and publish the remaining archives; never republish a version that is already on the registry (fix forward with a new version).

## 4. After publishing

- Check each package page on the registry, and install one package in an empty project to see the archive you published.
- Tag the release commit (`git tag -a v0.9.0 -m "lugos 0.9.0"`) and push the commits and the tag, with the maintainer's yes.
- Record the release in `docs/context/decisions.md`.

## SBOMs of the Python and Rust packages

Each Python wheel and each crate carries its CycloneDX 1.6 SBOM (ADR 0018, amendment of 2026-12-08), built from `python/uv.lock` or from `cargo metadata` as the npm SBOMs are from `bun.lock`:

- **In a wheel**, at `lugos_<name>-<version>.dist-info/sboms/sbom.cdx.json` (PEP 770), listed in `RECORD`: `unzip -p <wheel> '*.dist-info/sboms/sbom.cdx.json'`. The sdists carry none: whoever builds from one builds their own wheel.
- **In a crate**, at its root: `tar xzf <crate> -O lugos-<name>-<version>/sbom.cdx.json`. `rs-pack` writes `rust/<dir>/sbom.cdx.json` (git-ignored, listed in the crate's `include`) before `cargo package`; `bun scripts/sbom.ts --write-rust` writes them alone.

`py-pack` and `rs-pack` write and check them on the archives they test, and `check-licences` checks each closure. `uv build` writes no SBOM: the wheels of a release get theirs in the uv image, after the build and before `twine check` and the SHA-256 sums, with `.cache/bin/bun scripts/sbom.ts --wheels .cache/pypi-dist`. The Python 0.1.0 wheels carry none, under the maintainer's waiver (decisions, 8 Dec, "Maintainer: no SBOM for Python 0.1.0").

## Which Python and Rust packages a release publishes

A Python distribution or a Rust crate is published when it is ready and in step with its TypeScript counterpart (decisions, 11 Dec, "Maintainer: decisions on the review follow-ups"):

1. it is a member of its language's workspace (`python/pyproject.toml`, `rust/Cargo.toml`), which `py-pack` or `rs-pack` builds, installs and tests, and step 1 of the checklist has them pass;
2. its manifest declares the conformance pin of `conformance/pin.json`;
3. the parity map of its language ([Python](../conformance/parity/python.md), [Rust](../conformance/parity/rust.md)) covers its counterpart at that pin with no open divergence: the counterpart has rows and none is `out-of-scope`, no gap is `pending`, and every `divergence D-n` names a row of [conformance/divergences.md](../conformance/divergences.md) that is not closed (Python's `ag-ui` covers `elysia` too). The divergences a gap cites are those the maintainer accepted with their milestone;
4. every lugos package it requires (and, for a crate, its dev-dependencies) is published too.

The list is derived, not written by hand: `bun scripts/release-set.ts` prints it with the reason each held package is held, and `--write` rewrites the lists and commands below, which `scripts/test/release-set.test.ts` compares with the tree. Publish only what they name.

## Python (PyPI)

The Python distributions (`lugos-<name>`, under `python/`) that [the rule](#which-python-and-rust-packages-a-release-publishes) gives are published to PyPI by the maintainer, from his machine, like the npm packages: CI never publishes, and `check-publish` refuses `uv publish` and `twine upload` in any workflow or script. They are versioned together, on their own 0.y line until parity (ADR 0018, D6). Version 0.1.0 was published between 8 and 10 December 2026: PyPI's limit on new projects spread the eleven first uploads over three days.

<!-- release-set:python-list -->
The rule gives 15 of the 16 Python distributions, in publication order: `lugos-core`, `lugos-testing`, `lugos-provider-http`, `lugos-tools`, `lugos-evals`, `lugos-hitl`, `lugos-otel`, `lugos-rag`, `lugos-context`, `lugos-models`, `lugos-governance`, `lugos-a2ui`, `lugos-ag-ui`, `lugos-mcp`, `lugos-a2a`. Held back: `lugos-fastapi` (the parity map has no row of packages/fastapi).
<!-- /release-set:python-list -->

1. **Version.** Set `version` in every `python/*/pyproject.toml` to the release's, dropping the pre-release suffix (`0.2.0.dev0` becomes `0.2.0`), and the floor of every `lugos-*` requirement to that version (`>=0.2.0,<0.3`; `scripts/lib/py-metadata.ts` refuses any other floor). Date the version's section of [python/CHANGELOG.md](../python/CHANGELOG.md), which names the pin and the parity counts. Refresh `python/uv.lock` in the uv image (`uv lock --project python`, with the network), run the preflight (`… bun scripts/release-preflight.ts python`, checklist item 9), run `scripts/ci-local.sh all` (it must print `0`) and commit with `git commit -s`.
2. **Build and check** the distributions of the list, one `uv build --package` each (it takes one name), in the uv image that `UV311_IMAGE` names in `scripts/ci-local.sh`:

   <!-- release-set:python-build -->
   ```sh
   UV_IMAGE=$(grep '^UV311_IMAGE=' scripts/ci-local.sh | cut -d"'" -f2)
   rm -rf .cache/pypi-dist
   podman run --rm -e UV_CACHE_DIR=/app/.cache/uv -v "$PWD:/app:Z" -w /app/python "$UV_IMAGE" \
     sh -c 'for name in lugos-core lugos-testing lugos-provider-http lugos-tools lugos-evals lugos-hitl lugos-otel lugos-rag lugos-context lugos-models lugos-governance lugos-a2ui lugos-ag-ui lugos-mcp lugos-a2a; do
       uv build --package "$name" --out-dir /app/.cache/pypi-dist || exit 1
     done && uvx twine check --strict /app/.cache/pypi-dist/*'
   sha256sum .cache/pypi-dist/* > .cache/pypi-dist.sha256
   ```
   <!-- /release-set:python-build -->

   Each package README is its PyPI page, and the page of a published version never changes: read one before publishing.
3. **Publish** the list in its order, `lugos-core` first, with an API token that never reaches the shell history:

   <!-- release-set:python-publish -->
   ```sh
   sha256sum -c .cache/pypi-dist.sha256
   read -rsp 'PyPI token: ' UV_PUBLISH_TOKEN; echo; export UV_PUBLISH_TOKEN
   uv publish --check-url https://pypi.org/simple/ .cache/pypi-dist/lugos_core-*
   uv publish --check-url https://pypi.org/simple/ .cache/pypi-dist/lugos_testing-*
   uv publish --check-url https://pypi.org/simple/ .cache/pypi-dist/lugos_provider_http-*
   uv publish --check-url https://pypi.org/simple/ .cache/pypi-dist/lugos_tools-*
   uv publish --check-url https://pypi.org/simple/ .cache/pypi-dist/lugos_evals-*
   uv publish --check-url https://pypi.org/simple/ .cache/pypi-dist/lugos_hitl-*
   uv publish --check-url https://pypi.org/simple/ .cache/pypi-dist/lugos_otel-*
   uv publish --check-url https://pypi.org/simple/ .cache/pypi-dist/lugos_rag-*
   uv publish --check-url https://pypi.org/simple/ .cache/pypi-dist/lugos_context-*
   uv publish --check-url https://pypi.org/simple/ .cache/pypi-dist/lugos_models-*
   uv publish --check-url https://pypi.org/simple/ .cache/pypi-dist/lugos_governance-*
   uv publish --check-url https://pypi.org/simple/ .cache/pypi-dist/lugos_a2ui-*
   uv publish --check-url https://pypi.org/simple/ .cache/pypi-dist/lugos_ag_ui-*
   uv publish --check-url https://pypi.org/simple/ .cache/pypi-dist/lugos_mcp-*
   uv publish --check-url https://pypi.org/simple/ .cache/pypi-dist/lugos_a2a-*
   unset UV_PUBLISH_TOKEN
   ```
   <!-- /release-set:python-publish -->

   `--check-url` skips the files already on PyPI, so a publish that stopped halfway is run again as it is. PyPI limits how many new projects an account creates per hour (`429 Too many new projects created`): a new distribution may have to wait; files added to an existing project are not limited.
4. **After publishing**, check each page (`https://pypi.org/project/lugos-core/`), install `lugos-core` and `lugos-testing` in an empty virtual environment and run the root README's Python quickstart, then record the release in `docs/context/decisions.md`, tag it `python-v<version>`, and move the tree to the next pre-release (checklist item 10): `version = "0.3.0.dev0"` and floors `>=0.3.0.dev0,<0.4`, with a new changelog section.

## Rust (crates.io)

The crates (`lugos-<name>`, under `rust/`) that [the rule](#which-python-and-rust-packages-a-release-publishes) gives are published to crates.io by the maintainer, from his machine. CI never publishes. They are versioned together, through `[workspace.package]`, on their own 0.y line until parity (ADR 0018, D6). Each crate requires the other lugos crates at its own version, every other crate with a semver bound and never one exact version (`=`), and names `README.md` and the repository. `rs-pack` checks all three in every archive (`scripts/lib/rs-publish.ts`, `lugos-6g4`). The maintainer kept the names `lugos-<name>` and chose 0.1.0 as the first version on 9 December 2026 (decisions, 9 Dec, "Maintainer: crates.io names and version"); that day the eleven names and `lugos` were free.

<!-- release-set:rust-list -->
The rule gives 14 of the 15 crates, in publication order: `lugos-core`, `lugos-testing`, `lugos-provider-http`, `lugos-tools`, `lugos-evals`, `lugos-hitl`, `lugos-otel`, `lugos-rag`, `lugos-context`, `lugos-models`, `lugos-governance`, `lugos-mcp`, `lugos-a2a`, `lugos-ag-ui`. Held back: `lugos-axum` (the parity map has no row of packages/axum).
<!-- /release-set:rust-list -->

1. **Version.** Set `version` in `[workspace.package]` of `rust/Cargo.toml` to the release's, dropping the pre-release suffix (`0.2.0-dev` becomes `0.2.0`), and the `version` of every `lugos-*` requirement in `rust/*/Cargo.toml` likewise; date the version's section of [rust/CHANGELOG.md](../rust/CHANGELOG.md). Run the preflight (`… bun scripts/release-preflight.ts rust`, checklist item 9) and `scripts/ci-local.sh all` (it must print `0`), then commit with `git commit -s`. `rs-pack` writes each crate's SBOM, `rust/<dir>/sbom.cdx.json`, which the crate's `include` lists.
2. **Dry run**, in the stable image with the network. `cargo publish --workspace` orders the crates by their dependencies and checks each one against the others; an `--exclude` leaves out each crate the rule holds back. Each crate's SBOM is git-ignored but packaged, so cargo counts it as an uncommitted change. `--allow-dirty` lets it through, after `git status` has shown that `rust/` holds no other change:

   <!-- release-set:rust-dry-run -->
   ```sh
   test -z "$(git status --porcelain rust)" || { echo "rust/ has uncommitted changes"; exit 1; }
   RUST_IMAGE=$(podman images --format '{{.Repository}}:{{.Tag}}' | grep '^localhost/lugos-rust:1.100' | head -1)
   podman run --rm -e CARGO_HOME=/app/.cache/cargo -e CARGO_TARGET_DIR=/app/.cache/publish -v "$PWD:/app:Z" \
     -w /app/rust "$RUST_IMAGE" cargo publish --workspace --exclude lugos-axum --locked --allow-dirty --dry-run
   ```
   <!-- /release-set:rust-dry-run -->

   Then check the public API against the last release with `cargo-semver-checks`, which reads the baseline from crates.io: a breaking change needs a new minor version before 1.0 (a new major after), and the crate READMEs and the changelog must list it. The tool is installed into a cache folder of its own with its own lockfile, so it enters neither `rust/Cargo.lock` nor the images; record its version in the release's decisions row. Leave out each crate the last release did not publish, which has no baseline (after 0.1.1: `lugos-mcp`, `lugos-a2a` and `lugos-ag-ui`):

   ```sh
   podman run --rm -e CARGO_HOME=/app/.cache/semver-checks -e CARGO_TARGET_DIR=/app/.cache/semver-target -v "$PWD:/app:Z" -w /app/rust "$RUST_IMAGE" \
     sh -c 'cargo install --locked cargo-semver-checks && cargo semver-checks --workspace --exclude lugos-mcp --exclude lugos-a2a --exclude lugos-ag-ui --baseline-version 0.1.1'
   ```

3. **Publish.** The token is a crates.io API token with the scopes `publish-new`, `publish-update` and `yank` (to withdraw a broken release), restricted to the crates `lugos-*`. It lives in `~/.config/lugos/crates-token` (mode 600), outside the repository, like `~/.config/lugos/pypi-token`. The shell reads it into the environment of one command, which never prints it. Check the account first:

   <!-- release-set:rust-publish -->
   ```sh
   CARGO_REGISTRY_TOKEN=$(cat ~/.config/lugos/crates-token) sh -c \
     'curl -s -H "Authorization: $CARGO_REGISTRY_TOKEN" https://crates.io/api/v1/me' | jq -r .user.login
   CARGO_REGISTRY_TOKEN=$(cat ~/.config/lugos/crates-token) podman run --rm -e CARGO_REGISTRY_TOKEN -e CARGO_HOME=/app/.cache/cargo -e CARGO_TARGET_DIR=/app/.cache/publish -v "$PWD:/app:Z" \
     -w /app/rust "$RUST_IMAGE" cargo publish --workspace --exclude lugos-axum --locked --allow-dirty
   ```
   <!-- /release-set:rust-publish -->

   A published version can be yanked, never replaced. A run that stops halfway is resumed by publishing the remaining crates in the printed order, with `-p <crate>` for each. crates.io limits how many new crates an account creates in a burst, so a new crate may have to wait.
4. **After publishing**, check `https://crates.io/api/v1/crates/lugos-core` for each crate (200). Run `cargo add lugos-core lugos-testing` in an empty project and build the root README's Rust quickstart. Then update the version that `README.md`, `rust/README.md`, `rust/AGENTS.md` and each crate README's status line give, and drop their note that the code is ahead of it (`scripts/test/rust-readme-status.test.ts` checks them against `RELEASES`, item 11 of the checklist), and record the release in `docs/context/decisions.md`. Tag it `rust-v<version>` and move the tree to the next pre-release (checklist item 10): `version = "0.3.0-dev"` in `[workspace.package]` and in every `lugos-*` requirement, with a new changelog section.
