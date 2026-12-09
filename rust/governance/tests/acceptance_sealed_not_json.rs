// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/governance/test/acceptance/sealed-not-json.test.ts
//!
//! A sealed value that authenticates but is not JSON (ADR 0021, sections 3 and 6; lugos-59j): a
//! writer holding the caller's key sealed text that no JSON parser reads. Opening it fails like any
//! value that does not open, `store_decrypt_failed`, and the failure carries none of the
//! plaintext, which a parser's own error would quote: it keeps no source error, and neither its
//! `Display` nor its `Debug` text holds a word of it. The envelope is sealed here by hand with
//! `Aes256Gcm` and the associated data of its place.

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

const PLAINTEXT: &str = "secret-Ada-plaintext";
const WORDS: [&str; 3] = ["secret", "Ada", "plaintext"];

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

/// An envelope of `k1` sealing `text` with `key` at `field` of conversation `c`, no tenant.
fn sealed_by_hand(key: [u8; 32], field: &str, text: &str) -> Value {
    let iv = [7u8; 12];
    let aad = json!([1, "k1", "conversation", null, "c", field]).to_string();
    let payload = Payload { msg: text.as_bytes(), aad: aad.as_bytes() };
    let nonce = Nonce::try_from(&iv[..]).expect("12 bytes");
    let ct = Aes256Gcm::new(&key.into()).encrypt(&nonce, payload).expect("sealed");
    json!({ "v": 1, "kid": "k1", "iv": base64url(&iv), "ct": base64url(&ct) })
}

/// given a conversation exchange whose input, then output, is sealed under the key of the ring at
/// its place from a plaintext that is not JSON, when the conversation is loaded through encrypted,
/// then it rejects store_decrypt_failed with the message the sealed <field> of conversation record
/// c failed to open, with no cause, and nothing it carries holds a word of the plaintext
#[test]
fn a_sealed_plaintext_that_is_not_json_fails_without_its_words() {
    let none = ScopeShape::default();
    for bad in ["input:r1", "output:r1"] {
        let seal = |field: &str, value: &str| {
            let text = if field == bad { PLAINTEXT.to_owned() } else { json!(value).to_string() };
            sealed_by_hand(key(1), field, &text)
        };
        let inner = conversations(fixed(0));
        let input = seal("input:r1", "hello").to_string();
        let exchange = from_json(
            json!({ "runId": "r1", "input": input, "output": seal("output:r1", "world") }),
        );
        block_on(ManagedConversationStoreShape::append(&*inner, "c", exchange, &none))
            .expect("appended");

        let store = encrypted(
            inner as Arc<dyn ManagedConversationStoreShape>,
            EncryptOptions::new(Ring::one()),
        );
        let error =
            block_on(ManagedConversationStoreShape::load(&store, "c", 1, &none)).expect_err(bad);
        let expected = format!("the sealed {bad} of conversation record c failed to open");
        match error.downcast_ref::<CipherError>() {
            Some(CipherError::DecryptFailed(message)) => assert_eq!(message, &expected),
            _ => panic!("{bad}: not store_decrypt_failed: {error}"),
        }
        assert!(std::error::Error::source(&*error).is_none(), "{bad}: a source in {error:?}");
        for text in [format!("{error}"), format!("{error:?}")] {
            for word in WORDS {
                assert!(!text.contains(word), "{bad}: {word:?} in {text:?}");
            }
        }
    }
}
