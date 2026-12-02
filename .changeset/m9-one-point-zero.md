---
'@lugos/a2a': major
'@lugos/a2ui': major
'@lugos/ag-ui': major
'@lugos/core': major
'@lugos/elysia': major
'@lugos/evals': major
'@lugos/hitl': major
'@lugos/mcp': major
'@lugos/otel': major
'@lugos/provider-http': major
'@lugos/rag': major
'@lugos/testing': major
'@lugos/tools': major
---

lugos 1.0.0: the public API is frozen. From this release on, every `@lugos/*` package shares one version, and [docs/versioning.md](https://github.com/belenos-org/lugos/blob/main/docs/versioning.md) says what the public API is and what each kind of change costs: removing or changing anything public is a major release; adding an export, an optional field or a member to a public union is a minor one. Each package has a guide in `docs/guides/`, and `docs/standards.md` lists the standards it follows and their versions. Each archive ships its licence texts and a CycloneDX SBOM.
