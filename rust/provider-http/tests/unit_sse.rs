// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The hand-written server-sent events parser against the event stream interpretation of the
//! WHATWG HTML standard (section 9.2.6), with the standard's own examples where it gives them.

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use lugos_provider_http::internal::{SseEvent, SseParser, events};
use support::{chunked, response_of};

fn event(event: &str, data: &str, id: &str) -> SseEvent {
    SseEvent { event: event.to_owned(), data: data.to_owned(), id: id.to_owned() }
}

fn message(data: &str) -> SseEvent {
    event("message", data, "")
}

/// The events of `chunks`, fed one after the other to one parser.
fn parse(chunks: &[&[u8]]) -> Vec<SseEvent> {
    let mut parser = SseParser::default();
    chunks.iter().flat_map(|chunk| parser.feed(chunk)).collect()
}

/// FR-LANG45: given events with an event field, when they are parsed, then each event has that
/// type, and the type resets after each event
#[test]
fn event_field_sets_the_type() {
    let text = "event: add\ndata: 73857293\n\nevent: remove\ndata: 2153\n\ndata: 113411\n\n";
    assert_eq!(
        parse(&[text.as_bytes()]),
        vec![event("add", "73857293", ""), event("remove", "2153", ""), message("113411")]
    );
}

/// Comments are ignored, one leading space of a value is removed, and an id field with no value
/// resets the last event id
#[test]
fn comments_spaces_and_ids() {
    let text = ": test stream\n\ndata: first event\nid: 1\n\ndata:second event\nid\n\ndata:  third event\n\n";
    assert_eq!(
        parse(&[text.as_bytes()]),
        vec![
            event("message", "first event", "1"),
            message("second event"),
            message(" third event")
        ]
    );
}

/// Data lines of one event are joined with line feeds, and a field with no colon has an empty
/// value
#[test]
fn data_across_lines() {
    assert_eq!(parse(&[b"data: YHOO\ndata: +2\ndata: 10\n\n"]), vec![message("YHOO\n+2\n10")]);
    assert_eq!(parse(&[b"data\n\ndata\ndata\n\ndata:"]), vec![message(""), message("\n")]);
}

/// CR, LF and CRLF each end a line, even when a chunk ends between the CR and the LF
#[test]
fn line_ends() {
    let mixed = parse(&[b"data: a\r\rdata: b\r\n\r\ndata: c\n\ndata: d\r\n\n"]);
    assert_eq!(mixed, vec![message("a"), message("b"), message("c"), message("d")]);
    assert_eq!(parse(&[b"data: x\r", b"\ndata: y\r\n", b"\r", b"\n"]), vec![message("x\ny")]);
    assert_eq!(parse(&[b"data: x\r", b"\r"]), vec![message("x")]);
}

/// One byte order mark at the start of the stream is skipped, even split across chunks; a
/// second one is part of the line
#[test]
fn byte_order_mark() {
    assert_eq!(parse(&["\u{feff}data: bom\n\n".as_bytes()]), vec![message("bom")]);
    assert_eq!(parse(&[b"\xef", b"\xbb", b"\xbfdata: split\n\n"]), vec![message("split")]);
    let twice = "\u{feff}\u{feff}data: no\n\ndata: yes\n\n";
    assert_eq!(parse(&[twice.as_bytes()]), vec![message("yes")]);
}

/// A final event without a blank line is never dispatched
#[test]
fn final_event_without_blank_line() {
    assert_eq!(parse(&[b"data: a\n\ndata: b\n"]), vec![message("a")]);
    assert_eq!(parse(&[b"data: c"]), vec![]);
}

/// The retry field sets the reconnection time when it is digits only, and the last event id
/// stays set for later events; an id holding NULL is ignored
#[test]
fn retry_and_id() {
    let mut parser = SseParser::default();
    let first = parser.feed(b"retry: 3000\nid: 42\ndata: x\n\n");
    assert_eq!(first, vec![event("message", "x", "42")]);
    assert_eq!(parser.retry(), Some(3000));
    let second = parser.feed(b"retry: 3s\nretry\nid: a\0b\ndata: y\n\n");
    assert_eq!(second, vec![event("message", "y", "42")]);
    assert_eq!(parser.retry(), Some(3000));
}

/// A response body's chunks are folded into events as they arrive, a multi-byte character
/// split between chunks included
#[test]
fn events_of_a_body() {
    let answer = chunked(200, &[b"data: caf\xc3", b"\xa9\n", b"\nevent: done\ndata: 1\n\n"]);
    let support::Answer::Reply { status, headers, chunks } = answer else { unreachable!() };
    let body = response_of(status, headers, chunks).body;
    let read: Vec<_> = block_on(events(body).collect());
    let read: Vec<SseEvent> = read.into_iter().map(|event| event.expect("readable")).collect();
    assert_eq!(read, vec![message("café"), event("done", "1", "")]);
}
