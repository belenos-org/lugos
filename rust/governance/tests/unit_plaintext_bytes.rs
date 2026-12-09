// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! An authenticated plaintext that is not UTF-8, or that begins with a byte order mark
//! (divergence D-47; lugos-2nl): no lugos writer seals one, but a writer holding the caller's key
//! could. The reference and Python decode it leniently (U+FFFD for an invalid byte, a leading BOM
//! dropped) and read the JSON; Rust refuses both with `store_decrypt_failed`. The envelope is
//! sealed here by hand with `Aes256Gcm` and the associated data of its place.

mod support;

use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use futures::executor::block_on;
use lugos_governance::{CipherError, EncryptOptions, ManagedConversationStoreShape, encrypted};
use lugos_hitl::ScopeShape;
use serde_json::{Value, json};
use std::sync::Arc;
use support::keys::{Ring, key};
use support::{conversations, fixed, from_json};

/// The unpadded base64url text of `bytes`.
fn base64url(bytes: &[u8]) -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let (mut text, mut word, mut bits) = (String::new(), 0u32, 0);
    for byte in bytes {
        word = (word << 8) | u32::from(*byte);
        bits += 8;
        while bits >= 6 {
            bits -= 6;
            text.push(char::from(ALPHABET[((word >> bits) & 63) as usize]));
        }
    }
    if bits > 0 {
        text.push(char::from(ALPHABET[((word << (6 - bits)) & 63) as usize]));
    }
    text
}

/// An envelope of `k1` sealing `plaintext` with `key` at `field` of conversation `c`, no tenant.
fn sealed_by_hand(key: [u8; 32], field: &str, plaintext: &[u8]) -> Value {
    let iv = [7u8; 12];
    let aad = json!([1, "k1", "conversation", null, "c", field]).to_string();
    let payload = Payload { msg: plaintext, aad: aad.as_bytes() };
    let nonce = Nonce::try_from(&iv[..]).expect("12 bytes");
    let ct = Aes256Gcm::new(&key.into()).encrypt(&nonce, payload).expect("sealed");
    json!({ "v": 1, "kid": "k1", "iv": base64url(&iv), "ct": base64url(&ct) })
}

/// The error of loading conversation `c` through `encrypted` when its exchange's output is
/// sealed from `plaintext` under the key of the ring.
fn load_error(plaintext: &[u8]) -> lugos_core::BoxError {
    let none = ScopeShape::default();
    let inner = conversations(fixed(0));
    let input = sealed_by_hand(key(1), "input:r1", json!("hello").to_string().as_bytes());
    let output = sealed_by_hand(key(1), "output:r1", plaintext);
    let exchange =
        from_json(json!({ "runId": "r1", "input": input.to_string(), "output": output }));
    block_on(ManagedConversationStoreShape::append(&*inner, "c", exchange, &none))
        .expect("appended");
    let store = encrypted(
        inner as Arc<dyn ManagedConversationStoreShape>,
        EncryptOptions::new(Ring::one()),
    );
    match block_on(ManagedConversationStoreShape::load(&store, "c", 1, &none)) {
        Ok(loaded) => panic!("opened: {:?}", loaded.iter().map(|e| &e.output).collect::<Vec<_>>()),
        Err(error) => error,
    }
}

/// Asserts that `error` is `store_decrypt_failed` with the usual message, for the output of `c`.
fn assert_decrypt_failed(error: &lugos_core::BoxError, what: &str) {
    let expected = "the sealed output:r1 of conversation record c failed to open";
    match error.downcast_ref::<CipherError>() {
        Some(CipherError::DecryptFailed(message)) => assert_eq!(message, expected, "{what}"),
        _ => panic!("{what}: not store_decrypt_failed: {error}"),
    }
}

/// given a conversation exchange whose output is sealed under the key of the ring at its
/// place from the bytes 22 61 ff 62 22 (the JSON string "a<0xff>b", not UTF-8), when the
/// conversation is loaded through encrypted, then it rejects store_decrypt_failed with the message
/// the sealed output:r1 of conversation record c failed to open, where the reference and Python
/// open "a<U+FFFD>b" (divergence D-47)
#[test]
fn a_sealed_plaintext_that_is_not_utf8_is_refused() {
    let error = load_error(&[0x22, 0x61, 0xff, 0x62, 0x22]);
    assert_decrypt_failed(&error, "not UTF-8");
}

/// given a conversation exchange whose output is sealed under the key of the ring at its
/// place from the bytes ef bb bf 7b 7d (a byte order mark, then {}), when the conversation is
/// loaded through encrypted, then it rejects store_decrypt_failed with the message the sealed
/// output:r1 of conversation record c failed to open, where the reference and Python open {}
/// (divergence D-47)
#[test]
fn a_sealed_plaintext_that_begins_with_a_bom_is_refused() {
    let error = load_error(&[0xef, 0xbb, 0xbf, 0x7b, 0x7d]);
    assert_decrypt_failed(&error, "a BOM");
}
