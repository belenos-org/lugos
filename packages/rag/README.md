# @lugos/rag

> **Status: pre-alpha, not published.** The M2 API is in progress: this package exports nothing yet.

## Purpose

Retrieves passages that satisfy a mandatory filter nothing can bypass, cites them, and abstains when nothing is relevant enough. It also chunks Markdown and indexes documents, skipping unchanged ones.

## Install

Not published yet. Once it is published:

```sh
bun add @lugos/rag
```

## API surface

None yet. The API arrives with milestone M2.

## Non-goals

- No vector store: the caller passes a `VectorPort` adapter.
- No default similarity threshold: it depends on the embedding model and is calibrated by the caller.
- No reranking, hybrid search or token-based chunking.
- No default provider, no network call of its own and no telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
