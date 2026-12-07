// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A port that hands each model call to the port the caller chooses.

use super::report::not_sent;
use futures::stream::{self, BoxStream, StreamExt};
use lugos_core::{BoxError, ModelPort, ModelRequest, ModelStreamPart};
use std::sync::Arc;

/// Chooses the port of a model call.
pub type ChooseFn =
    Arc<dyn Fn(&ModelRequest) -> Result<Arc<dyn ModelPort>, BoxError> + Send + Sync>;

/// A port that hands each model call to the port its `choose` returns; see [`routed_model`].
#[derive(Clone)]
pub struct RoutedModel {
    choose: ChooseFn,
    id: String,
}

/// A port that hands each model call to the port `choose(request)` returns, and yields its parts
/// unchanged. When `choose` fails, the stream yields one `error` part with `request_sent: false`
/// and no port is called. `id` is the caller's.
pub fn routed_model(
    choose: impl Fn(&ModelRequest) -> Result<Arc<dyn ModelPort>, BoxError> + Send + Sync + 'static,
    id: &str,
) -> RoutedModel {
    RoutedModel { choose: Arc::new(choose), id: id.to_owned() }
}

impl ModelPort for RoutedModel {
    fn id(&self) -> &str {
        &self.id
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let choose = Arc::clone(&self.choose);
        let chosen = async move {
            match choose(&request) {
                Ok(port) => port.stream(request),
                Err(error) => stream::once(async move { not_sent(error.as_ref()) }).boxed(),
            }
        };
        stream::once(chosen).flatten().boxed()
    }
}
