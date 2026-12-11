// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-RPP4: the HTTP transport moved to `lugos-core` (ADR 0027, §2, Q2), and this crate re-exports
//! it, so `lugos_provider_http::HttpTransport` and `lugos_core::HttpTransport` name one trait: a
//! transport written for either path is accepted wherever either is expected, and a caller's code
//! compiles unchanged.

mod support;

use futures::FutureExt;
use futures::future::BoxFuture;
use futures::stream::{self, StreamExt};
use lugos_core::ModelStreamPart;
use std::any::TypeId;
use std::sync::{Arc, Mutex};
use support::{Scripted, ask, parts, provider_with, reply};

/// A streamed chat reply whose text is `Hello`.
const STREAM: &str = concat!(
    "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Hello\"}}]}\n\n",
    "data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n",
    "data: [DONE]\n\n",
);

/// A transport written against the core's path alone, answering every request with `STREAM`.
#[derive(Default)]
struct CoreSide {
    urls: Mutex<Vec<String>>,
}

impl lugos_core::HttpTransport for CoreSide {
    fn send(
        &self,
        request: lugos_core::HttpRequest,
    ) -> BoxFuture<'static, Result<lugos_core::HttpResponse, lugos_core::BoxError>> {
        self.urls.lock().expect("unpoisoned").push(request.url);
        let chunks = vec![Ok::<_, lugos_core::BoxError>(STREAM.as_bytes().to_vec())];
        let body: lugos_core::HttpBody = stream::iter(chunks).boxed();
        let headers = vec![("content-type".to_owned(), "text/event-stream".to_owned())];
        async move { Ok(lugos_core::HttpResponse { status: 200, headers, body }) }.boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        async {}.boxed()
    }
}

/// The text a chat model over `transport` streams for one user message.
fn chat_text(transport: Arc<dyn lugos_provider_http::HttpTransport>) -> String {
    let model = provider_with(transport, |_| {}).chat("gpt-test", Default::default());
    let parts = parts(model.expect("a model").as_ref(), ask("Hi"));
    let deltas = parts.iter().map(|part| match part {
        ModelStreamPart::TextDelta { delta } => delta.as_str(),
        _ => "",
    });
    deltas.collect()
}

/// FR-RPP4: given the transport items of `lugos_core` and of `lugos_provider_http`, when their
/// types are compared, then each path names the same item.
#[test]
fn fr_rpp4_both_paths_name_one_trait() {
    assert_eq!(
        TypeId::of::<dyn lugos_core::HttpTransport>(),
        TypeId::of::<dyn lugos_provider_http::HttpTransport>()
    );
    assert_eq!(
        TypeId::of::<lugos_core::HttpRequest>(),
        TypeId::of::<lugos_provider_http::HttpRequest>()
    );
    assert_eq!(
        TypeId::of::<lugos_core::HttpResponse>(),
        TypeId::of::<lugos_provider_http::HttpResponse>()
    );
    assert_eq!(TypeId::of::<lugos_core::HttpBody>(), TypeId::of::<lugos_provider_http::HttpBody>());
}

/// FR-RPP4: given a transport implementing `lugos_provider_http::HttpTransport` and one
/// implementing `lugos_core::HttpTransport`, when each is passed where an `Arc<dyn
/// lugos_core::HttpTransport>` and an `Arc<dyn lugos_provider_http::HttpTransport>` are expected,
/// then each drives `http_provider` to the streamed reply.
#[test]
fn fr_rpp4_a_transport_of_either_path_drives_the_provider() {
    let headers = [("content-type", "text/event-stream")];
    let scripted =
        Arc::new(Scripted::new(vec![reply(200, &headers, STREAM), reply(200, &headers, STREAM)]));
    let as_core: Arc<dyn lugos_core::HttpTransport> = scripted.clone();
    let as_provider: Arc<dyn lugos_provider_http::HttpTransport> = scripted.clone();
    assert_eq!([chat_text(as_core), chat_text(as_provider)], ["Hello", "Hello"]);
    assert_eq!(scripted.requests().len(), 2);

    let core_side = Arc::new(CoreSide::default());
    let as_core: Arc<dyn lugos_core::HttpTransport> = core_side.clone();
    let as_provider: Arc<dyn lugos_provider_http::HttpTransport> = core_side.clone();
    assert_eq!([chat_text(as_core), chat_text(as_provider)], ["Hello", "Hello"]);
    let url = format!("{}/chat/completions", support::BASE_URL);
    assert_eq!(*core_side.urls.lock().expect("unpoisoned"), vec![url.clone(), url]);
}
