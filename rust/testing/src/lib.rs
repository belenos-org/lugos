// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Test helpers of lugos (ADR 0002, section 9): record and replay of HTTP exchanges as JSON
//! cassettes, a scripted model, a fixed clock, sequential ids, a seeded generator, a transport that
//! refuses the network, canonical JSON, a deterministic embedder, an in-memory vector port, and
//! the contracts of the model port, the run store, the conversation store, the approval store and
//! the vector port.
#![doc = include_str!("../README.md")]
#![forbid(unsafe_code)]
#![deny(missing_docs)]
// The crate's own `Fetch`, `HttpRequest` and `HttpResponse` are deprecated, kept for its callers.
#![allow(deprecated)]

mod approval_contract;
mod canonical;
mod cassette;
mod clock;
mod contracts;
mod conversations;
mod deny_network;
mod http;
mod ids;
mod lifecycle_contracts;
mod managed;
mod model;
mod prompt_contract;
mod prompts;
mod random;
mod record_replay;
mod secrets;
mod sha256;
mod store_contracts;
mod vector_contract;
mod vectors;

pub use approval_contract::approval_store_contract;
pub use canonical::canonical;
pub use cassette::{Cassette, CassetteBody, CassetteFormField, CassetteRequest, CassetteResponse};
pub use clock::{FixedClock, fixed_clock};
pub use contracts::{ContractCase, ModelPortScenario, model_port_contract, model_port_scenarios};
pub use conversations::{
    MemoryConversationStore, managed_memory_conversation_store, memory_conversation_store,
};
pub use deny_network::{NetworkAttempt, NetworkDenial, deny_network};
pub use http::{Fetch, HttpRequest, HttpResponse};
pub use ids::{SequentialIds, sequential_ids};
pub use lifecycle_contracts::{
    OpaqueStores, approval_store_lifecycle_contract, conversation_store_lifecycle_contract,
    opaque_field_contract, run_store_lifecycle_contract,
};
pub use managed::{
    AcquiredOf, ApprovalRecordOf, ApprovalWriteOf, AskSlot, Deleted, LabelsShape, LifecycleShape,
    ListQueryShape, ManagedApprovalStoreShape, ManagedConversationStoreShape, ManagedRunStoreShape,
    Page, PruneQueryShape, RunClaimOf, RunRecordOf, RunWriteOf, ScopeShape, StateSlot, StoredRunOf,
    SummaryShape,
};
pub use model::{FakeModel, Turn, fake_model};
pub use prompt_contract::prompt_source_contract;
pub use prompts::{
    MemoryPromptSource, Prompt, PromptEntry, PromptNotFound, PromptRef, PromptSourceShape,
    memory_prompt_source,
};
pub use random::{SeededRandom, seeded_random};
pub use record_replay::{Mode, RecordReplay, RecordReplayOptions, record_replay};
pub use secrets::find_key_like;
pub use store_contracts::{conversation_store_contract, run_store_contract};
pub use vector_contract::{listable_vector_port_contract, vector_port_contract};
pub use vectors::{
    DocumentListQueryShape, DocumentPageShape, HashEmbedder, ListableVectorPortShape,
    ListedDocumentShape, MemoryVectorPort, hash_embedder, memory_vector_port,
};
