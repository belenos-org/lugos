// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Server-sent events, parsed as the WHATWG HTML standard's event stream interpretation says,
//! hand-written (ADR 0018, section 7).

use crate::transport::http::HttpBody;
use futures::stream::{self, BoxStream, StreamExt};
use lugos_core::BoxError;

/// One dispatched event.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SseEvent {
    /// Its type: the `event` field, or `message`.
    pub event: String,
    /// Its `data` lines, joined with line feeds.
    pub data: String,
    /// The last event id the stream set, or `""`.
    pub id: String,
}

const BOM: &[u8] = b"\xef\xbb\xbf";

/// An incremental parser: bytes in, dispatched events out. A stream that ends without a blank
/// line after its last event never dispatches that event.
#[derive(Debug, Default)]
pub struct SseParser {
    /// The bytes of a line not yet ended.
    pending: Vec<u8>,
    /// Whether the start of the stream, and any byte order mark there, is behind.
    started: bool,
    /// Whether the last line ended with CR, so that a following LF ends nothing more.
    after_cr: bool,
    event: String,
    data: String,
    id: String,
    retry: Option<u64>,
}

impl SseParser {
    /// Reads one chunk of the stream and returns the events it completes.
    pub fn feed(&mut self, chunk: &[u8]) -> Vec<SseEvent> {
        self.pending.extend_from_slice(chunk);
        if !self.started {
            if self.pending.len() < BOM.len() && BOM.starts_with(&self.pending) {
                return Vec::new();
            }
            if self.pending.starts_with(BOM) {
                self.pending.drain(..BOM.len());
            }
            self.started = true;
        }
        let mut events = Vec::new();
        let mut start = 0;
        for at in 0..self.pending.len() {
            let byte = self.pending[at];
            if std::mem::take(&mut self.after_cr) && byte == b'\n' {
                start = at + 1;
                continue;
            }
            if byte == b'\r' || byte == b'\n' {
                // CR and LF are ASCII, so a line never splits a multi-byte character.
                let line = String::from_utf8_lossy(&self.pending[start..at]).into_owned();
                self.after_cr = byte == b'\r';
                start = at + 1;
                events.extend(self.line(&line));
            }
        }
        self.pending.drain(..start);
        events
    }

    /// The reconnection time the stream last set with a valid `retry` field, in milliseconds.
    pub fn retry(&self) -> Option<u64> {
        self.retry
    }

    /// Processes one line: a blank line dispatches, and a field (none for a comment, whose colon
    /// comes first) is the text before the first colon, its value the rest without one leading space.
    fn line(&mut self, line: &str) -> Option<SseEvent> {
        if line.is_empty() {
            return self.dispatch();
        }
        let (field, value) = match line.split_once(':') {
            Some((field, value)) => (field, value.strip_prefix(' ').unwrap_or(value)),
            None => (line, ""),
        };
        match field {
            "event" => value.clone_into(&mut self.event),
            "data" => {
                self.data.push_str(value);
                self.data.push('\n');
            }
            "id" if !value.contains('\0') => value.clone_into(&mut self.id),
            "retry" if !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit()) => {
                self.retry = value.parse().ok().or(self.retry);
            }
            _ => {}
        }
        None
    }

    /// The event the buffers hold, if any data was set; the type and data buffers are reset,
    /// the last event id kept.
    fn dispatch(&mut self) -> Option<SseEvent> {
        let event = std::mem::take(&mut self.event);
        let mut data = std::mem::take(&mut self.data);
        // A data buffer that holds anything ends with the line feed its last line added.
        data.pop()?;
        let event = if event.is_empty() { "message".to_owned() } else { event };
        Some(SseEvent { event, data, id: self.id.clone() })
    }
}

/// The events of a response body, in order; a chunk that cannot be read is an `Err`.
pub fn events(body: HttpBody) -> BoxStream<'static, Result<SseEvent, BoxError>> {
    body.scan(SseParser::default(), |parser, chunk| {
        let read: Vec<Result<SseEvent, BoxError>> = match chunk {
            Ok(bytes) => parser.feed(&bytes).into_iter().map(Ok).collect(),
            Err(error) => vec![Err(error)],
        };
        futures::future::ready(Some(stream::iter(read)))
    })
    .flatten()
    .boxed()
}
