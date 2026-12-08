# Environment

## Machine and paths

- Repository: `github.com/belenos-org/lugos`, branch `main`, public. It moved from the personal account `bioinfornatics` to the `belenos-org` organisation on 2026-12-01; GitHub redirects the old links, but the old name is retired, so always use the new one.
- Local working copy: `~/Codes/me/belenos-org/lugos` since 2026-12-01. A symbolic link keeps the old path `~/Codes/me/lugos` working; mount the real path in containers, since SELinux relabelling (`:Z`) through a link can misbehave.
- OS: Linux (GNOME on Wayland). The shell is bash.
- Containers: **podman**, rootless. Mount with `:Z` (SELinux).

## Toolchain

- **Use the pinned Bun container** for every check. The host Bun (1.3.12) is older than the target and has already produced false failures (TLS hostname checks):

  ```bash
  B="podman run --rm -v $PWD:/app:Z -w /app docker.io/oven/bun:1.4.5-slim"
  $B bun install
  $B bun test
  ```

- **Node** for the compatibility jobs, each pinned by digest: **22** (`docker.io/library/node:22.23.5-bookworm-slim`, stage `test-node`, with the coverage thresholds), **24** (`node:24.22.3-bookworm-slim`, stage `test-node24`) and **26** (`node:26.13.1-bookworm-slim`, stage `test-node26`). The last two run the same Vitest suite without coverage. Packages declare `"engines": { "node": ">=22" }`. Move the floor when Node 22 reaches end of life on 2027-04-30.
- **One command for every gate:** `scripts/ci-local.sh [install|check|test-bun|test-node|test-node24|test-node26|all]`. It runs the pinned images, which are listed with their digests in ADR 0001 §3 and in the script. Every stage after `install` runs with `--network=none`. The `install` stage is frozen (`--frozen-lockfile`); after an approved dependency change, refresh `bun.lock` with a plain `bun install` in the same pinned Bun image, with network, then rerun the stage.
- **Version pins.** Pin the base images by tag in the docs and by digest in CI. Pin dependencies to exact versions, through the lockfile committed.
- **Python** (M15, ADR 0018): the Python implementation runs only in the pinned uv images (`ghcr.io/astral-sh/uv:0.13.12-python3.11-trixie-slim` and `…-python3.14-trixie-slim`, by digest in `scripts/ci-local.sh`). `scripts/ci-local.sh install` syncs `python/.venv` and `python/.venv-3.14` from `python/uv.lock`; after an approved change to `python/pyproject.toml`, refresh the lock with `uv lock` in the 3.11 image, with network, then rerun `install`. The host's Python is never used.
- **Rust** (M15, ADR 0018): the Rust implementation runs only in two images that `scripts/ci-local.sh install` builds from `scripts/containers/rust.Containerfile` over `docker.io/library/rust:1.85.1-slim` (the MSRV) and `docker.io/library/rust:1.100.1-slim` (the current stable), both pinned by digest in `scripts/ci-local.sh`, adding `rustfmt`, `clippy` and `llvm-tools`; their local tags (`localhost/lugos-rust:<version>-<digest prefix>`) change with the base digest. `install` fetches the crates of `rust/Cargo.lock` into `.cache/cargo` with network; every Rust stage then runs with `--network=none`. After an approved change to a `Cargo.toml`, refresh the lock with `cargo generate-lockfile` (or `cargo update -p <crate> --precise <version>`) in the MSRV image, with network, then rerun `install`. The host's toolchain is never used.

## Identities

- **Git author:** `PhD Jonathan MERCIER <jonathan@mercier.paris>` (personal). Commits carry `Signed-off-by` (`git commit -s`).
- **GitHub CLI:** `gh` is logged in on the **personal** account `agenturix` (renamed from `bioinfornatics` on 2026-12-08; switched by the maintainer on 2026-11-29). Check `gh auth status` before any remote operation. Never use the professional account for this project.
- **GitHub organisation:** the repository belongs to `belenos-org`, which gathers the maintainer's free-software projects with no toll (lugos and belisama); `agenturix` (formerly `bioinfornatics`) is its administrator. Two-factor authentication is not required in the organisation for now, by the maintainer's choice, to be revisited before a second member joins or before the first publication. The belisama repository is not touched from lugos sessions.
- **npm:** check `npm whoami` and the registry (`https://registry.npmjs.org/`) before anything related to publishing. Never publish to a company registry. npm scopes stay separate per project: `@lugos/*` for lugos, `@belisama/*` for belisama; the organisation is not an npm scope.

## Actions that need explicit approval

Ask the maintainer and wait for an explicit "yes" in the current conversation before:

- creating a remote repository, changing its visibility, or pushing to it;
- reserving an npm scope or name, `npm publish`, `npm dist-tag`, `npm deprecate`;
- any call to a paid API, including the single live smoke test of M1 (Scaleway);
- adding a dependency outside the allow-list, or any dependency with telemetry;
- deleting history, force-pushing or rewriting tags.

Local commits on `main` are fine.

## Secrets

- A Scaleway API key is needed **only** for the live smoke test. The maintainer provides it at run time through an environment variable. Never write it to disk, a cassette, a log or a commit.
- Cassettes are recorded with redaction of `Authorization` headers and any key-like value, and the redaction is checked by a test.

## Live smoke test

The `live` stage (M1 D-3, ADR 0002 §9) and `record-golden` (below) are the only stages besides `install` with network access. Neither is part of `all` or of CI. Only the maintainer runs them, because they call Scaleway with his key.

```bash
scripts/ci-local.sh live                     # the smoke test; prompts for the key, input hidden
scripts/ci-local.sh live completion-tokens   # the M4 check of lugos-1n9, same prompt
```

The optional argument names a case file of `typescript/packages/provider-http/test/live/` from the script's allow-list (`smoke`, the default, and `completion-tokens`); any other value exits with status 2, so no arbitrary path runs.

- The script prompts for the key without echo (the key stays out of the shell history and off the screen) and passes it to the container by name (`-e SCW_SECRET_KEY`), so the value never appears on a command line or on disk. Without a key, or without a terminal to prompt in, the stage exits with status 2.
- **The key** is a Scaleway IAM API key whose principal may use Generative APIs. Check the exact permission set in the Scaleway console (it should be named like `GenerativeApisModelAccess`).
- **Optional variables**, also passed by name: `SCW_PROJECT_ID` selects the project-scoped URL `https://api.scaleway.ai/<project>/v1`, and `LUGOS_LIVE_BASE_URL` overrides the URL completely. The default is `https://api.scaleway.ai/v1`.
- **What runs.** `typescript/packages/provider-http/test/live/smoke.live.ts`, under `bunfig.live.toml`, which has no `denyNetwork` preload. Its name does not match `*.test.ts`, so `bun test` and Vitest never pick it up. It makes six small requests: an agent with one tool (two chat model calls, `maxSteps` 3, `maxOutputTokens` 200), one JSON-schema chat, one raw `json_schema.strict` probe, embeddings of two strings, and the transcription of one second of a generated tone.
- **What it writes.** Real cassettes in `typescript/packages/provider-http/test/cassettes/live/<case>/`, and `observations.json` beside them, which answers the "still unverified" list of ADR 0002: usage in the stream, `strict` accepted, `verbose_json` segments, and the rate-limit header *names*. The same observations are logged as `[live]` lines.
- **`completion-tokens`** (`test/live/completion-tokens.live.ts`, approved on 2026-11-30 at 16:31 for one session, `lugos-1n9`) makes six small chat requests to the same model: a 300-word essay prompt with a limit of 16 tokens, once in `max_tokens` and once in `max_completion_tokens` (finish reason, output tokens, whether they stay within 16, the HTTP status: a 400 means the field is refused); then an agent in tool-only mode (`endOn: 'answer'`, temperature 0) told not to call its tool, three times with `toolChoice: 'required'` and once with the tool named (whether the run ends `end` through the tool or with `run.error` `tool_call_missing`, and the `tool_choice` sent). It writes cassettes in `test/cassettes/live-m4/<case>/` and `observations.json` beside them, renames any project id in cassette names to the placeholder, and checks that no written file holds the key or the project id. The observations are data: a provider that ignores a field does not fail the session.
- **Afterwards:** run `scripts/ci-local.sh check` (its secret scan covers the cassettes) and read the observations. Then an agent turns the live cassettes into replay tests that replace the hand-written ones, and updates ADR 0002 and `facts.md`. Commit nothing before the check passes.

## Live golden-set recording

The `record-golden` stage (M3 D-3, approved on 2026-11-30 for one recording) follows the same rules as `live`: it has network access, the maintainer runs it with his key, the variables are passed by name, it uses `bunfig.live.toml`, and it is never part of `all` or CI. Without the key it exits with status 2.

```bash
scripts/ci-local.sh record-golden   # prompts for the key, input hidden
```

- **What runs.** `typescript/examples/golden-live/record.live.ts`, a script rather than a test file. It indexes the golden-set corpus with `qwen3-embedding-8b`, then asks the 30 questions through the reader conversation (Elysia plugin and AG-UI client) to `mistral-small-3.2-24b-instruct-2506`. It makes about 90 chat requests and 50 embedding requests, roughly 100,000 tokens, which is about 0.02 €. The bound is 0.01 € of chat per question.
- **What it writes.** `typescript/examples/golden-live/cassettes/index/` and `cassettes/<question id>/`, and `report.json`, which gives the scores, the out-of-corpus abstention rate, draft citations, usage and cost. Project ids in cassette names become the placeholder `00000000-0000-4000-8000-000000000000`. If any written file holds the key or the project id, the script exits with status 1.
- **Afterwards:**
  1. Run `scripts/ci-local.sh check`.
  2. Rename `typescript/examples/golden-live/golden-live.test.ts.pending` to `golden-live.test.ts`. It is the offline replay test.
  3. Run `scripts/ci-local.sh all`.

  If out-of-corpus abstention is below 90 %, the test named after the roadmap criterion fails. Report that result; do not adjust anything to make it pass.

Machine-specific notes (research tips, the first consumer's repository) are in the private `local.md`.
