// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! ADR 0022, section 4: the `ureq` transport, offline. A loopback HTTP/1.1 server, written here,
//! serves the reference's cassettes on `127.0.0.1`, which the `--network=none` containers reach;
//! the provider driven through `UreqTransport` gives the same parts and sends the same body as the
//! in-process replay. It is the one file of rust/ that may use `std::net` (ADR 0022, section 5;
//! `NETWORK_TEST_FILES` in scripts/lib/deps-rust.ts), for the server only.
#![cfg(feature = "ureq")]
#![allow(clippy::disallowed_types, clippy::disallowed_methods)]

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::ModelStreamPart;
use lugos_provider_http::{
    HttpProviderConfig, HttpRequest, HttpTransport, ModelOptions, UreqTransport, http_provider,
};
use serde_json::Value;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::thread;
use std::time::Duration;
use support::{Replay, cassettes, json_parts, parts};

/// A request the server read: its method, path and body.
#[derive(Debug)]
struct Seen {
    method: String,
    path: String,
    body: Vec<u8>,
}

/// What the server answers to one request, in chunked encoding, one chunk at a time. Before each
/// chunk after the first it waits on `gate` when given, or `pause` otherwise; it reports on
/// `closed` whether a write failed (the client went away).
#[derive(Default)]
struct Answer {
    status: u16,
    headers: Vec<(String, String)>,
    chunks: Vec<Vec<u8>>,
    gate: Option<Receiver<()>>,
    pause: Duration,
    closed: Option<Sender<bool>>,
    /// Never answer: hold the connection open for this long.
    silent: Option<Duration>,
}

fn answer(status: u16, headers: &[(&str, &str)], body: &str) -> Answer {
    Answer {
        status,
        headers: headers.iter().map(|(n, v)| ((*n).to_owned(), (*v).to_owned())).collect(),
        chunks: vec![body.as_bytes().to_vec()],
        ..Answer::default()
    }
}

/// Reads one request: the request line, the headers, and a `content-length` body.
fn read_request(stream: &TcpStream) -> Seen {
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    reader.read_line(&mut line).expect("a request line");
    let mut words = line.split_whitespace();
    let method = words.next().unwrap_or_default().to_owned();
    let path = words.next().unwrap_or_default().to_owned();
    let mut length = 0;
    loop {
        let mut header = String::new();
        reader.read_line(&mut header).expect("a header line");
        let header = header.trim_end();
        if header.is_empty() {
            break;
        }
        if let Some((name, value)) = header.split_once(':') {
            if name.eq_ignore_ascii_case("content-length") {
                length = value.trim().parse().expect("a length");
            }
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body).expect("the body");
    Seen { method, path, body }
}

/// Writes `answer` on `stream`; returns whether every write succeeded.
fn write_answer(mut stream: &TcpStream, answer: &Answer) -> bool {
    let mut head = format!("HTTP/1.1 {} Answer\r\n", answer.status);
    for (name, value) in &answer.headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str("transfer-encoding: chunked\r\nconnection: close\r\n\r\n");
    if stream.write_all(head.as_bytes()).and_then(|()| stream.flush()).is_err() {
        return false;
    }
    for (index, chunk) in answer.chunks.iter().enumerate() {
        if index > 0 {
            match &answer.gate {
                Some(gate) => gate.recv().expect("the gate opens"),
                None => thread::sleep(answer.pause),
            }
        }
        let frame = [format!("{:x}\r\n", chunk.len()).as_bytes(), chunk, b"\r\n"].concat();
        if stream.write_all(&frame).and_then(|()| stream.flush()).is_err() {
            return false;
        }
    }
    stream.write_all(b"0\r\n\r\n").and_then(|()| stream.flush()).is_ok()
}

/// Serves `answers` in order, one connection each, and sends each request it reads on the
/// returned channel. Returns the base URL `http://127.0.0.1:<port>/v1`.
fn serve(answers: Vec<Answer>) -> (String, Receiver<Seen>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("a loopback port");
    let port = listener.local_addr().expect("an address").port();
    let (seen, requests) = channel();
    thread::spawn(move || {
        for answer in answers {
            let (stream, _) = listener.accept().expect("a connection");
            if let Some(hold) = answer.silent {
                thread::sleep(hold);
                continue;
            }
            let _ = seen.send(read_request(&stream));
            let complete = write_answer(&stream, &answer);
            if let Some(closed) = &answer.closed {
                let _ = closed.send(!complete);
            }
        }
    });
    (format!("http://127.0.0.1:{port}/v1"), requests)
}

/// The first cassette of `folder`, read as JSON.
fn cassette(folder: &str) -> Value {
    let mut files: Vec<_> = std::fs::read_dir(cassettes(folder))
        .expect("the cassette folder")
        .map(|entry| entry.expect("an entry").path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    files.sort();
    let text = std::fs::read_to_string(&files[0]).expect("a cassette");
    serde_json::from_str(&text).expect("JSON")
}

/// The recorded response of a cassette as the server's answer.
fn recorded(cassette: &Value) -> Answer {
    let response = &cassette["response"];
    let headers: Vec<(String, String)> = response["headers"]
        .as_object()
        .map(|headers| {
            headers
                .iter()
                .filter(|(name, _)| {
                    !matches!(name.as_str(), "content-length" | "transfer-encoding")
                })
                .map(|(name, value)| (name.clone(), value.as_str().unwrap_or_default().to_owned()))
                .collect()
        })
        .unwrap_or_default();
    Answer {
        status: u16::try_from(response["status"].as_u64().expect("a status")).expect("a u16"),
        headers,
        chunks: vec![response["body"].as_str().expect("a text body").as_bytes().to_vec()],
        ..Answer::default()
    }
}

const MODEL_ID: &str = "mistral-small-3.2-24b-instruct-2506";
const FOLDER: &str = "chat-text-final-usage";

fn chat_request() -> lugos_core::ModelRequest {
    let mut request = lugos_core::ModelRequest::default();
    request.messages = serde_json::from_value(serde_json::json!([
        { "role": "system", "content": "You are terse." },
        { "role": "user", "content": [{ "type": "text", "text": "Say hello." }] }
    ]))
    .expect("messages");
    request
}

fn provider_at(
    base: &str,
    edit: impl FnOnce(&mut HttpProviderConfig),
) -> lugos_provider_http::HttpProvider {
    let mut config = HttpProviderConfig::new(base, Arc::new(UreqTransport::new()));
    config.random = Some(Arc::new(|| 0.0));
    edit(&mut config);
    http_provider(config).expect("a valid configuration")
}

/// ADR 0022 §4: given the chat cassette served on loopback, when the provider streams through
/// UreqTransport, then it gives the parts of the in-process replay and sends the same method, path
/// and body
#[test]
fn a_cassette_served_on_loopback_gives_the_parts_of_the_replay() {
    let replay = Replay::new(FOLDER);
    let replayed = {
        let chat =
            support::provider_with(Arc::new(replay.clone()), |config| config.max_retries = 0)
                .chat(MODEL_ID, ModelOptions::default())
                .expect("a model");
        parts(chat.as_ref(), chat_request())
    };

    let (base, requests) = serve(vec![recorded(&cassette(FOLDER))]);
    let chat = provider_at(&base, |config| config.max_retries = 0)
        .chat(MODEL_ID, ModelOptions::default())
        .expect("a model");
    let served = parts(chat.as_ref(), chat_request());

    assert_eq!(json_parts(&served), json_parts(&replayed));
    assert!(matches!(served.last(), Some(ModelStreamPart::Finish { .. })), "{served:?}");
    let seen = requests.recv().expect("one request");
    assert_eq!((seen.method.as_str(), seen.path.as_str()), ("POST", "/v1/chat/completions"));
    let sent: Value = serde_json::from_slice(&seen.body).expect("a JSON body");
    assert_eq!(sent, support::body_of(&replay.requests()[0]));
}

/// ADR 0022 §4: given a 429 with retry-after 0, then the cassette, when the provider streams with
/// one retry, then it waits through the transport's sleep, sends twice and finishes
#[test]
fn a_429_is_retried_after_the_transport_sleeps() {
    let (base, requests) = serve(vec![
        answer(429, &[("retry-after", "0")], "{\"error\":{\"message\":\"slow down\"}}"),
        recorded(&cassette(FOLDER)),
    ]);
    let chat = provider_at(&base, |config| config.max_retries = 1)
        .chat(MODEL_ID, ModelOptions::default())
        .expect("a model");
    let served = parts(chat.as_ref(), chat_request());
    assert!(matches!(served.last(), Some(ModelStreamPart::Finish { .. })), "{served:?}");
    assert_eq!(requests.try_iter().count(), 2);
}

fn post(base: &str) -> HttpRequest {
    HttpRequest {
        method: "POST".to_owned(),
        url: format!("{base}/stream"),
        headers: vec![("content-type".to_owned(), "application/json".to_owned())],
        body: b"{}".to_vec(),
    }
}

/// ADR 0022 §2: given a body the server sends in two chunks, the second only once the first was
/// read, when the response is read, then the headers and the first chunk arrive before the second
/// is written, and the body ends after it
#[test]
fn the_body_streams_chunk_by_chunk() {
    let (open, gate) = channel();
    let (base, _requests) = serve(vec![Answer {
        status: 200,
        headers: vec![("x-test".to_owned(), "yes".to_owned())],
        chunks: vec![b"first".to_vec(), b"second".to_vec()],
        gate: Some(gate),
        ..Answer::default()
    }]);
    let transport = UreqTransport::new();
    let mut response = block_on(transport.send(post(&base))).expect("a response");
    assert_eq!(response.status, 200);
    assert!(response.headers.iter().any(|(name, value)| name == "x-test" && value == "yes"));
    let first = block_on(response.body.next()).expect("a chunk").expect("no error");
    assert_eq!(first, b"first");
    open.send(()).expect("the server waits");
    let second = block_on(response.body.next()).expect("a chunk").expect("no error");
    assert_eq!(second, b"second");
    assert!(block_on(response.body.next()).is_none());
}

/// ADR 0022 §2: given a long body, when the reader drops it after the first chunk, then the
/// transport's thread stops reading and the connection closes, which the server sees as a failed
/// write
#[test]
fn a_dropped_body_closes_the_connection() {
    let (closed, report) = channel();
    let (base, _requests) = serve(vec![Answer {
        status: 200,
        chunks: vec![vec![b'x'; 16 * 1024]; 4096],
        pause: Duration::from_millis(1),
        closed: Some(closed),
        ..Answer::default()
    }]);
    let transport = UreqTransport::new();
    let mut response = block_on(transport.send(post(&base))).expect("a response");
    block_on(response.body.next()).expect("a chunk").expect("no error");
    drop(response);
    let failed = report.recv_timeout(Duration::from_secs(30)).expect("the server reports");
    assert!(failed, "the server wrote the whole body to a reader that went away");
}

/// ADR 0022 §2: given a port nothing listens on, when a request is sent, then `send` resolves to
/// an error, not a response
#[test]
fn a_refused_connection_is_an_error() {
    let port =
        TcpListener::bind("127.0.0.1:0").expect("a port").local_addr().expect("an address").port();
    let transport = UreqTransport::new();
    let sent = block_on(transport.send(post(&format!("http://127.0.0.1:{port}/v1"))));
    assert!(sent.is_err());
}

/// ADR 0022 §1: given a server that never answers and a read timeout of 200 ms, when a request is
/// sent, then `send` resolves to an error once the timeout passes
#[test]
fn a_read_timeout_ends_a_silent_exchange() {
    let (base, _requests) =
        serve(vec![Answer { silent: Some(Duration::from_secs(10)), ..Answer::default() }]);
    let transport = UreqTransport::with_timeouts(
        Some(Duration::from_secs(5)),
        Some(Duration::from_millis(200)),
    );
    let started = std::time::Instant::now();
    let sent = block_on(transport.send(post(&base)));
    assert!(sent.is_err());
    assert!(started.elapsed() < Duration::from_secs(5), "{:?}", started.elapsed());
}

/// ADR 0022 §2: the transport's sleep waits about the time asked, on its own thread
#[test]
fn sleep_waits() {
    let transport = UreqTransport::default();
    let started = std::time::Instant::now();
    block_on(transport.sleep(50));
    assert!(started.elapsed() >= Duration::from_millis(50));
}
