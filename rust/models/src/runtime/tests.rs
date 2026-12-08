// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! SHA-256, written by hand, against the test vectors of FIPS 180-4 (the NIST examples for
//! SHA-256: one block, two blocks, the 896-bit message and a million `a`) and the empty text; and
//! the drivers of the crate-private queue behind `flush()` and `refresh()`.

use super::hash::{request_text, sha256};
use super::report::Queue;
use futures::future::{self, FutureExt};
use futures::task::{self, ArcWake};
use lugos_core::ModelRequest;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, mpsc};
use std::task::Context;
use std::time::Duration;

/// The digests of the FIPS 180-4 examples and of the empty text, in lower-case hexadecimal.
#[test]
fn sha256_gives_the_fips_digests() {
    let million = "a".repeat(1_000_000);
    let cases = [
        ("", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
        ("abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"),
        (
            "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
        ),
        (
            "abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu",
            "cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1",
        ),
        (&million, "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"),
    ];
    for (text, digest) in cases {
        assert_eq!(sha256(text), digest, "{} bytes", text.len());
    }
}

/// The request text writes numbers as ECMAScript does: a whole double without a fraction, a
/// large one with its exponent sign, and a seed as a number.
#[test]
fn request_text_writes_numbers_as_ecmascript() {
    let mut request = ModelRequest::default();
    (request.temperature, request.max_output_tokens, request.seed) =
        (Some(1e21), Some(5), Some(-3));
    assert_eq!(
        request_text("p", &request),
        r#"["p",{"messages":[],"tools":[],"toolChoice":"auto","responseFormat":{"type":"text"},"maxOutputTokens":5,"temperature":1e+21,"seed":-3}]"#
    );
}

/// Counts the times it is woken.
#[derive(Default)]
struct Wakes(AtomicUsize);

impl ArcWake for Wakes {
    fn wake_by_ref(wakes: &Arc<Self>) {
        wakes.0.fetch_add(1, Ordering::SeqCst);
    }
}

/// Queued work that drives its own queue puts a waker of the queue's among its drivers; waking the
/// drivers wakes it, and so the drivers again, which must not wait on the lock it holds (N-13).
/// That work never completes, so `drain()` stays pending.
#[test]
fn queued_work_driving_its_own_queue_does_not_block() {
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let queue = Arc::new(Queue::default());
        let own = Arc::clone(&queue);
        queue.push(async move { own.drain().await }.boxed());
        let pending = Arc::clone(&queue).drain().now_or_never().is_none();
        queue.push(future::ready(()).boxed());
        sender.send(pending).ok();
    });
    let pending = receiver.recv_timeout(Duration::from_secs(10));
    assert_eq!(pending, Ok(true), "one poll of drain() returns, pending, and push() returns");
}

/// A driver polled again with the same waker is kept once, so queued work wakes it once (N-15).
/// The first poll runs the pending work, after which the running set wakes the drivers once.
#[test]
fn a_driver_polled_again_is_woken_once() {
    let queue = Arc::new(Queue::default());
    queue.push(future::pending().boxed());
    let wakes = Arc::new(Wakes::default());
    let waker = task::waker(Arc::clone(&wakes));
    let mut drain = Arc::clone(&queue).drain().boxed();
    for _ in 0..3 {
        assert!(drain.poll_unpin(&mut Context::from_waker(&waker)).is_pending());
    }
    let before = wakes.0.load(Ordering::SeqCst);
    queue.push(future::ready(()).boxed());
    assert_eq!(wakes.0.load(Ordering::SeqCst) - before, 1);
}
