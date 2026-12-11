// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The `ureq` transport, behind the feature `ureq` (ADR 0022): an HTTP client the caller
//! constructs and passes to `http_provider`. Each request runs on a thread of its own, with
//! ureq's blocking client, and its head and body come back through `futures` channels, so any
//! executor can drive it and lugos adds no async runtime. It connects only for a request the
//! caller's model call makes.

use futures::channel::{mpsc, oneshot};
use futures::executor::block_on;
use futures::future::BoxFuture;
use futures::{FutureExt, SinkExt, StreamExt};
use lugos_core::{BoxError, HttpRequest, HttpResponse, HttpTransport};
use std::io::Read;
use std::sync::Arc;
use std::thread;
use std::time::Duration;
use ureq::config::AutoHeaderValue;
use ureq::tls::{Certificate, RootCerts, TlsConfig, TlsProvider};

/// The size of each body chunk the thread reads.
const CHUNK: usize = 64 * 1024;
/// The chunks read ahead of the reader.
const AHEAD: usize = 4;

/// An `HttpTransport` over ureq 3 with rustls and the system's root certificates (feature
/// `ureq`; ADR 0022).
///
/// - Every status is a response: a 4xx or 5xx is not an error, so the provider maps it.
/// - Redirects are not followed: a 3xx comes back as its response.
/// - No proxy is read from the environment and no `user-agent` is added: the request carries the
///   provider's headers only. A caller who needs a proxy brings its own transport.
/// - TLS uses aws-lc-rs's provider and the roots of the system's store, read once by `new`; a
///   system without a store has no roots, and its TLS handshakes fail. The handshake offers the
///   hybrid post-quantum group X25519MLKEM768 first, then the classical ones.
/// - Dropping the future or the body stops the request's thread at its next chunk. A blocking
///   connect or read cannot be interrupted: it ends at its timeout (`with_timeouts`), or when the
///   peer answers.
#[derive(Debug, Clone)]
pub struct UreqTransport {
    agent: ureq::Agent,
}

impl Default for UreqTransport {
    fn default() -> Self {
        Self::new()
    }
}

impl UreqTransport {
    /// A transport with no timeouts: a connect, or a read of a peer that never answers, waits
    /// for ever, and only dropping the future or the body abandons it, while its thread stays
    /// blocked until the peer answers or the connection fails. `Default` is this transport. Bound
    /// the waits with `with_timeouts`, and a whole run by dropping its future (ADR 0022, amended
    /// on 11 December 2026).
    pub fn new() -> Self {
        Self::with_timeouts(None, None)
    }

    /// A transport whose connection waits at most `connect`, and whose response head and each
    /// read of its body wait at most `read`.
    pub fn with_timeouts(connect: Option<Duration>, read: Option<Duration>) -> Self {
        let roots = rustls_native_certs::load_native_certs()
            .certs
            .iter()
            .map(|der| Certificate::from_der(der.as_ref()).to_owned())
            .collect::<Vec<_>>();
        let provider = crypto_provider();
        let tls = TlsConfig::builder()
            .provider(TlsProvider::Rustls)
            .root_certs(RootCerts::Specific(Arc::new(roots)))
            .unversioned_rustls_crypto_provider(Arc::new(provider))
            .build();
        let config = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .max_redirects(0)
            .max_redirects_will_error(false)
            .proxy(None)
            .user_agent(AutoHeaderValue::None)
            .timeout_connect(connect)
            .timeout_recv_response(read)
            .timeout_recv_body(read)
            .tls_config(tls)
            .build();
        Self { agent: config.into() }
    }
}

/// The TLS provider the transport gives rustls, with its key-exchange groups in preference order.
fn crypto_provider() -> rustls::crypto::CryptoProvider {
    // aws-lc-rs (ADR 0022, Q1 as amended on 2026-12-09); `prefer-post-quantum` puts the hybrid
    // X25519MLKEM768 first.
    rustls::crypto::aws_lc_rs::default_provider()
}

#[cfg(test)]
mod tests;

type Head = Result<HttpResponse, BoxError>;

impl HttpTransport for UreqTransport {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let agent = self.agent.clone();
        let (head, answer) = oneshot::channel::<Head>();
        let spawned = thread::Builder::new()
            .name("lugos-http".to_owned())
            .spawn(move || exchange(&agent, request, head));
        async move {
            spawned.map_err(|error| -> BoxError { Box::new(error) })?;
            answer.await.unwrap_or_else(|_| Err("the transport's thread ended early".into()))
        }
        .boxed()
    }

    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        let (done, waited) = oneshot::channel::<()>();
        let spawned = thread::Builder::new().name("lugos-http-sleep".to_owned()).spawn(move || {
            thread::sleep(Duration::from_millis(ms));
            let _ = done.send(());
        });
        async move {
            if spawned.is_ok() {
                let _ = waited.await;
            }
        }
        .boxed()
    }
}

/// Sends `request`, answers its head on `head`, then streams its body until the end, an error, or
/// a reader that went away.
fn exchange(agent: &ureq::Agent, request: HttpRequest, head: oneshot::Sender<Head>) {
    let mut built =
        ureq::http::Request::builder().method(request.method.as_str()).uri(&request.url);
    for (name, value) in &request.headers {
        built = built.header(name, value);
    }
    let sent = built
        .body(request.body)
        .map_err(|error| -> BoxError { Box::new(error) })
        .and_then(|built| agent.run(built).map_err(|error| -> BoxError { Box::new(error) }));
    let response = match sent {
        Ok(response) => response,
        Err(error) => {
            let _ = head.send(Err(error));
            return;
        }
    };
    let (parts, body) = response.into_parts();
    let headers = parts
        .headers
        .iter()
        .map(|(name, value)| {
            (name.as_str().to_owned(), String::from_utf8_lossy(value.as_bytes()).into_owned())
        })
        .collect();
    let (mut chunks, body_stream) = mpsc::channel::<Result<Vec<u8>, BoxError>>(AHEAD);
    let answered = head.send(Ok(HttpResponse {
        status: parts.status.as_u16(),
        headers,
        body: body_stream.boxed(),
    }));
    if answered.is_err() {
        return;
    }
    let mut reader = body.into_reader();
    let mut buffer = vec![0; CHUNK];
    loop {
        let item = match reader.read(&mut buffer) {
            Ok(0) => return,
            Ok(read) => Ok(buffer[..read].to_vec()),
            Err(error) => Err(Box::new(error) as BoxError),
        };
        let failed = item.is_err();
        if block_on(chunks.send(item)).is_err() || failed {
            return;
        }
    }
}
