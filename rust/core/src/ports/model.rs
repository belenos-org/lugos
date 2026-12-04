// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The model port.

use crate::domain::model_call::{ModelRequest, ModelStreamPart};
use futures::stream::BoxStream;

/// A model: lugos sends it a request and reads the parts it streams back.
pub trait ModelPort: Send + Sync {
    /// The model's id, written into `run.started`.
    fn id(&self) -> &str;

    /// Streams the reply to `request`; a completed stream ends with one `finish` part.
    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart>;
}
