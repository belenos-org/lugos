// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Shared doubles of lugos-provider-http's tests: a scripted transport, and the replaying
//! transport of `lugos_testing` seen as an `HttpTransport` (decisions, 4 Dec, M15 T14 and T16a).
#![allow(dead_code)]

use futures::FutureExt;
use futures::future::BoxFuture;
use futures::stream::{self, StreamExt};
use lugos_core::BoxError;
use lugos_provider_http::{HttpRequest, HttpResponse, HttpTransport};
use lugos_testing::{Fetch, Mode, RecordReplay, RecordReplayOptions, record_replay};
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// One scripted answer: a response's status, headers and body chunks, or a failed send.
pub enum Answer {
    Reply { status: u16, headers: Vec<(String, String)>, chunks: Vec<Vec<u8>> },
    Fail(String),
}

/// An answer with `status`, `headers` and a one-chunk text body.
pub fn reply(status: u16, headers: &[(&str, &str)], body: &str) -> Answer {
    let headers = headers.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned()));
    Answer::Reply { status, headers: headers.collect(), chunks: vec![body.as_bytes().to_vec()] }
}

/// An answer whose body arrives in the given chunks.
pub fn chunked(status: u16, chunks: &[&[u8]]) -> Answer {
    Answer::Reply {
        status,
        headers: Vec::new(),
        chunks: chunks.iter().map(|c| c.to_vec()).collect(),
    }
}

#[derive(Default)]
struct Log {
    answers: VecDeque<Answer>,
    requests: Vec<HttpRequest>,
    sleeps: Vec<u64>,
}

/// A transport that answers its script in order and records the requests and the waits.
#[derive(Clone)]
pub struct Scripted(Arc<Mutex<Log>>);

impl Scripted {
    pub fn new(answers: Vec<Answer>) -> Self {
        Self(Arc::new(Mutex::new(Log { answers: answers.into(), ..Log::default() })))
    }

    pub fn requests(&self) -> Vec<HttpRequest> {
        self.0.lock().expect("unpoisoned").requests.clone()
    }

    pub fn sleeps(&self) -> Vec<u64> {
        self.0.lock().expect("unpoisoned").sleeps.clone()
    }
}

/// A response whose body yields `chunks`.
pub fn response_of(
    status: u16,
    headers: Vec<(String, String)>,
    chunks: Vec<Vec<u8>>,
) -> HttpResponse {
    let body = stream::iter(chunks.into_iter().map(Ok::<_, BoxError>)).boxed();
    HttpResponse { status, headers, body }
}

impl HttpTransport for Scripted {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let mut log = self.0.lock().expect("unpoisoned");
        log.requests.push(request);
        let answer = log.answers.pop_front().unwrap_or(Answer::Fail("no scripted answer".into()));
        async move {
            match answer {
                Answer::Reply { status, headers, chunks } => {
                    Ok(response_of(status, headers, chunks))
                }
                Answer::Fail(message) => Err(message.into()),
            }
        }
        .boxed()
    }

    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        self.0.lock().expect("unpoisoned").sleeps.push(ms);
        async {}.boxed()
    }
}

/// The folder of a reference cassette set, read in place.
pub fn cassettes(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/provider-http/test/cassettes")
        .join(name)
}

/// `lugos_testing`'s replaying transport, seen as an `HttpTransport` that never waits.
pub struct Replay(RecordReplay);

impl Replay {
    pub fn new(folder: &str) -> Self {
        let mut options = RecordReplayOptions::default();
        options.dir = cassettes(folder);
        options.mode = Mode::Replay;
        Self(record_replay(options))
    }
}

impl HttpTransport for Replay {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let mut sent = lugos_testing::HttpRequest::new(&request.method, &request.url);
        sent.headers = request.headers;
        sent.body = request.body;
        let answer = self.0.fetch(sent);
        async move {
            let answer = answer.await?;
            Ok(response_of(answer.status, answer.headers, vec![answer.body]))
        }
        .boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        async {}.boxed()
    }
}
