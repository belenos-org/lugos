// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-PRT13 (M18; ADR 0021, sections 3 and 6): the NIST CAVP excerpt of
//! `conformance/fixtures/governance/aes-256-gcm-cavp.json` (96-bit IVs, 128-bit tags, non-empty
//! associated data) run through `aes-gcm`'s `Aes256Gcm`, the primitive `lugos-governance` seals
//! with.

mod support;

use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use serde_json::Value;
use support::keys::{fixture, hex};

/// FR-PRT13: given the CAVP excerpt, when Rust's Aes256Gcm encrypts each encryption vector and
/// opens each decryption vector, then every vector matches, failures included
#[test]
fn cavp_vectors() {
    let excerpt = fixture("aes-256-gcm-cavp.json");
    let vectors = excerpt["vectors"].as_array().expect("vectors");
    assert_eq!(vectors.len(), 100);
    let (mut encrypted, mut opened, mut refused) = (0, 0, 0);
    for vector in vectors {
        let field = |name: &str| hex(vector[name].as_str().unwrap_or(""));
        let key: [u8; 32] = field("key").try_into().expect("a 256-bit key");
        let cipher = Aes256Gcm::new(&key.into());
        let iv = Nonce::try_from(field("iv").as_slice()).expect("a 96-bit IV");
        let (aad, ct, tag) = (field("aad"), field("ct"), field("tag"));
        let sealed = [ct.as_slice(), tag.as_slice()].concat();
        let name = format!("{} count {}", vector["file"], vector["count"]);
        if vector["file"] == "gcmEncryptExtIV256.rsp" {
            let payload = Payload { msg: &field("pt"), aad: &aad };
            assert_eq!(cipher.encrypt(&iv, payload).ok(), Some(sealed), "{name}");
            encrypted += 1;
            continue;
        }
        let opening = cipher.decrypt(&iv, Payload { msg: &sealed, aad: &aad });
        match &vector["pt"] {
            Value::Null => {
                assert!(opening.is_err(), "{name}: a failing tag opened");
                refused += 1;
            }
            pt => {
                assert_eq!(opening.ok(), Some(hex(pt.as_str().expect("pt"))), "{name}");
                opened += 1;
            }
        }
    }
    assert_eq!((encrypted, opened, refused), (40, 32, 28));
}
