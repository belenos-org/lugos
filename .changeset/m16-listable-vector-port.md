---
"@lugos/rag": minor
"@lugos/testing": minor
---

Document listing for vector stores (M16, ADR 0020 §7).

- `@lugos/rag` exports `ListableVectorPort`: a `VectorPort` with `listDocuments({ limit, cursor? })`, which answers `{ items: { documentId, fingerprint }[], cursor? }`, so that an application finds every document its store holds, to erase or re-index them. `limit` is an integer from 1 to 1,000, another value is refused with `config_invalid`; the core `VectorPort` is unchanged.
- `@lugos/testing` exports the same type structurally as `ListableVectorPortShape`, and `memoryVectorPort()` now returns it: `listDocuments` lists in ascending order of document id by Unicode code point, the cursor being the last id listed.
- `@lugos/testing/contracts` exports `listableVectorPortContract(makePort)`, whose cases check that a paging lists every document present exactly once, with its last fingerprint, in pages of at most `limit`, and leaves out a document deleted before its page.
