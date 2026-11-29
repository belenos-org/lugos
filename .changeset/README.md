# Changesets

Every change to a package's public behaviour or API adds a changeset:

```sh
bunx changeset
```

Releases use `changeset version` followed by `bun install` to refresh `bun.lock`. `changeset publish` is never used, and CI never publishes. Publication is a manual step that needs the maintainer's explicit approval (ADR 0001, section 10).
