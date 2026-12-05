// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Test helpers of lugos (ADR 0002, section 9): record and replay of HTTP exchanges as JSON
//! cassettes, a scripted model, a fixed clock, sequential ids, a seeded generator, a transport that
//! refuses the network, canonical JSON, and the contracts of the model port, the run store, the
//! conversation store and the approval store.
#![doc = include_str!("../README.md")]
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod approval_contract;
mod canonical;
mod cassette;
mod clock;
mod contracts;
mod deny_network;
mod http;
mod ids;
mod model;
mod random;
mod record_replay;
mod secrets;
mod sha256;
mod store_contracts;

pub use approval_contract::approval_store_contract;
pub use canonical::canonical;
pub use cassette::{Cassette, CassetteBody, CassetteFormField, CassetteRequest, CassetteResponse};
pub use clock::{FixedClock, fixed_clock};
pub use contracts::{ContractCase, ModelPortScenario, model_port_contract, model_port_scenarios};
pub use deny_network::{NetworkAttempt, NetworkDenial, deny_network};
pub use http::{Fetch, HttpRequest, HttpResponse};
pub use ids::{SequentialIds, sequential_ids};
pub use model::{FakeModel, Turn, fake_model};
pub use random::{SeededRandom, seeded_random};
pub use record_replay::{Mode, RecordReplay, RecordReplayOptions, record_replay};
pub use secrets::find_key_like;
pub use store_contracts::{conversation_store_contract, run_store_contract};
