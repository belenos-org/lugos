// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Retrieval for lugos agents (ADR 0004, section 3; ADR 0006, section 8).
#![doc = include_str!("../README.md")]
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod domain;
mod runtime;

pub use domain::chunker::{Chunk, ChunkOptions, chunk_markdown};
pub use domain::document::SourceDocument;
pub use domain::filter::{Passage, Retrieval};
pub use runtime::grounding::{CitedFn, FeedbackFn, GroundedCitationsOptions, grounded_citations};
pub use runtime::indexing::{
    DocumentListQuery, DocumentPage, IndexOptions, IndexReport, ListableVectorPort, ListedDocument,
    index_documents,
};
pub use runtime::retriever::{
    MandatoryFilter, RetrieveOptions, Retriever, RetrieverOptions, retriever,
};
pub use runtime::tool::{RetrievalInput, RetrievalTool, RetrievalToolOptions, retrieval_tool};
