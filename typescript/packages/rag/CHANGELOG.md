# @lugos/rag

## 0.9.0

### Minor Changes

- 8a23e45: First `@lugos/rag` API. `retriever({ embedder, vectors, mandatoryFilter, topK, minSimilarity?, sourceKeys? })` queries a `VectorPort` with the mandatory clauses followed by the caller's or the model's clauses, never merged, checks every hit against them again, and returns passages `{ id, documentId, content, similarity, source }` by similarity descending, at most `topK`, or `{ abstain: true, passages: [] }` when none reaches `minSimilarity`; an empty mandatory filter throws `LugosConfigError`. `retrievalTool` exposes it to the model as a `read` tool. `chunkMarkdown` cuts Markdown on headings and paragraph, line and word boundaries, in code points, with a bounded overlap, never splitting fenced code. `indexDocuments` skips documents whose fingerprint (SHA-256 of the normalized text, metadata, chunk options and embedding model id) is unchanged, and replaces changed ones atomically with chunk ids `${documentId}#${index}`.
- 664e4c9: `@lugos/rag` adds the grounding guard `groundedCitations({ cited, tool?, feedback? })`: a middleware that discards a reply citing a passage id that no earlier result of the retrieval tool returned in the run, including its tool calls, and guides the model with feedback naming those ids. A truncated retrieval result grounds nothing.
- lugos 0.9.0, the first published release. Every `@lugos/*` package shares one version. The public API is the one 1.0 will freeze, but 0.9 makes no stability promise yet: until 1.0.0, a breaking change is a minor release and anything else a patch, as [docs/versioning.md](https://github.com/belenos-org/lugos/blob/main/docs/versioning.md) says. Each package has a guide in `docs/guides/`, and `docs/standards.md` lists the standards it follows and their versions. Each archive ships its licence texts and a CycloneDX SBOM.

### Patch Changes

- 2d79fda: Create the `@lugos/tools`, `@lugos/rag`, `@lugos/hitl` and `@lugos/evals` packages. They export nothing yet; their M2 API follows.
- 3cfd00a: Every package declares `"engines": { "node": ">=22" }`, the oldest Node line it is tested on. CI now also runs the test suite on Node 24 and Node 26. Bun is not declared in `engines`, because package managers do not enforce that key; the README states the supported Bun version.
- Updated dependencies [8d9f573]
- Updated dependencies [b83dd44]
- Updated dependencies [f3f1a10]
- Updated dependencies [37cda99]
- Updated dependencies [a9107a9]
- Updated dependencies [9e0efdd]
- Updated dependencies [1f18c71]
- Updated dependencies [89274f4]
- Updated dependencies [64c8437]
- Updated dependencies [c8a4578]
- Updated dependencies [c8a4578]
- Updated dependencies [c8a4578]
- Updated dependencies [3263b66]
- Updated dependencies [b2f37db]
- Updated dependencies [ad1776c]
- Updated dependencies [7b950d3]
- Updated dependencies [307b7dc]
- Updated dependencies [c07e7fc]
- Updated dependencies [2dc061d]
- Updated dependencies [c973b5c]
- Updated dependencies [d57bea3]
- Updated dependencies [538b5cc]
- Updated dependencies
- Updated dependencies [217eaa2]
- Updated dependencies [ca9e814]
- Updated dependencies [bbe3828]
- Updated dependencies [3cfd00a]
  - @lugos/core@0.9.0
