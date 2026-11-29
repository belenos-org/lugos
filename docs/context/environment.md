# Environment

## Machine and paths

- Repository: `/home/jmercier/Codes/me/lugos`, branch `main`, local only (no remote yet).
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
- **One command for every gate:** `scripts/ci-local.sh [install|check|test-bun|test-node|all]`. It runs the pinned images, which are listed with their digests in ADR 0001 §3 and in the script. Every stage after `install` runs with `--network=none`.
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

## Research tips (this machine)

- Generic web search (`ddgs`) is blocked here (CAPTCHAs).
- What works:
  - `curl -sL -A Mozilla/5.0 <url> | uvx html2text --ignore-links`;
  - the GitHub API (`gh api ...`);
  - the npm registry (`https://registry.npmjs.org/<pkg>/latest`, `https://registry.npmjs.org/-/v1/search?text=...`);
  - the Hacker News Algolia API;
  - raw files from `raw.githubusercontent.com`.
- Scaleway documentation is readable from `github.com/scaleway/docs-content`.

## Relationship with the first consumer

- The first consumer's infrastructure lives in another repository, managed in a different session. Its tracker references lugos as task `familly-fuw.12` (M0).
- **Do not modify that repository from a lugos session.** Report milestone progress to the maintainer, who updates the consumer side.
