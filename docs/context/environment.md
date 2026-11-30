# Environment

## Machine and paths

- Repository: `github.com/bioinfornatics/lugos`, branch `main`, public.
- OS: Linux (GNOME on Wayland). The shell is bash.
- Containers: **podman**, rootless. Mount with `:Z` (SELinux).

## Toolchain

- **Use the pinned Bun container** for every check. The host Bun (1.3.12) is older than the target and has already produced false failures (TLS hostname checks):

  ```bash
  B="podman run --rm -v $PWD:/app:Z -w /app docker.io/oven/bun:1.4.5-slim"
  $B bun install
  $B bun test
  ```

- **Node 22** for the compatibility job: `docker.io/library/node:22.23.5-bookworm-slim`, pinned by digest.
- **One command for every gate:** `scripts/ci-local.sh [install|check|test-bun|test-node|all]`. It runs the pinned images, which are listed with their digests in ADR 0001 §3 and in the script. Every stage after `install` runs with `--network=none`. The `install` stage is frozen (`--frozen-lockfile`); after an approved dependency change, refresh `bun.lock` with a plain `bun install` in the same pinned Bun image, with network, then rerun the stage.
- **Version pins.** Pin the base images by tag in the docs and by digest in CI. Pin dependencies to exact versions, through the lockfile committed.
- **Python is not used by lugos.**

## Identities

- **Git author:** `PhD Jonathan MERCIER <jonathan@mercier.paris>` (personal). Commits carry `Signed-off-by` (`git commit -s`).
- **GitHub CLI:** `gh` is logged in on the **personal** account `bioinfornatics` (switched by the maintainer on 2026-11-29). Check `gh auth status` before any remote operation. Never use the professional account for this project.
- **npm:** check `npm whoami` and the registry (`https://registry.npmjs.org/`) before anything related to publishing. Never publish to a company registry.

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

The `live` stage (M1 D-3, ADR 0002 §9) is the only one with network access. It is never part of `all` or of CI. Only the maintainer runs it, because it calls Scaleway with his key.

```bash
read -rs SCW_SECRET_KEY && export SCW_SECRET_KEY && scripts/ci-local.sh live; unset SCW_SECRET_KEY
```

- `read -rs` keeps the key out of the shell history and off the screen. The script passes it to the container by name (`-e SCW_SECRET_KEY`), so the value never appears on a command line or on disk. Without the variable, the stage exits with status 2.
- **The key** is a Scaleway IAM API key whose principal may use Generative APIs. Check the exact permission set in the Scaleway console (it should be named like `GenerativeApisModelAccess`).
- **Optional variables**, also passed by name: `SCW_PROJECT_ID` selects the project-scoped URL `https://api.scaleway.ai/<project>/v1`, and `LUGOS_LIVE_BASE_URL` overrides the URL completely. The default is `https://api.scaleway.ai/v1`.
- **What runs.** `packages/provider-openai-compatible/test/live/smoke.live.ts`, under `bunfig.live.toml`, which has no `denyNetwork` preload. Its name does not match `*.test.ts`, so `bun test` and Vitest never pick it up. It makes six small requests: an agent with one tool (two chat model calls, `maxSteps` 3, `maxOutputTokens` 200), one JSON-schema chat, one raw `json_schema.strict` probe, embeddings of two strings, and the transcription of one second of a generated tone.
- **What it writes.** Real cassettes in `packages/provider-openai-compatible/test/cassettes/live/<case>/`, and `observations.json` beside them, which answers the "still unverified" list of ADR 0002: usage in the stream, `strict` accepted, `verbose_json` segments, and the rate-limit header *names*. The same observations are logged as `[live]` lines.
- **Afterwards:** run `scripts/ci-local.sh check` (its secret scan covers the cassettes) and read the observations. Then an agent turns the live cassettes into replay tests that replace the hand-written ones, and updates ADR 0002 and `facts.md`. Commit nothing before the check passes.

Machine-specific notes (research tips, the first consumer's repository) are in the private `local.md`.
