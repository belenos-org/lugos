---
'@lugos/rag': minor
---

First `@lugos/rag` API. `retriever({ embedder, vectors, mandatoryFilter, topK, minSimilarity?, sourceKeys? })` queries a `VectorPort` with the mandatory clauses followed by the caller's or the model's clauses, never merged, checks every hit against them again, and returns passages `{ id, documentId, content, similarity, source }` by similarity descending, at most `topK`, or `{ abstain: true, passages: [] }` when none reaches `minSimilarity`; an empty mandatory filter throws `LugosConfigError`. `retrievalTool` exposes it to the model as a `read` tool. `chunkMarkdown` cuts Markdown on headings and paragraph, line and word boundaries, in code points, with a bounded overlap, never splitting fenced code. `indexDocuments` skips documents whose fingerprint (SHA-256 of the normalized text, metadata, chunk options and embedding model id) is unchanged, and replaces changed ones atomically with chunk ids `${documentId}#${index}`.
