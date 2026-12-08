// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Key rings for the encryption tests, as the reference's `ring` of `encrypted.test.ts`: keys by
//! id, a current key the test moves, and every call with its scope; the fixtures' hex and
//! base64url; the code of a cipher error.

use futures::FutureExt;
use futures::future::{self, BoxFuture};
use lugos_core::BoxError;
use lugos_governance::{CipherError, CurrentKey, KeyRing};
use lugos_hitl::ScopeShape;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// A key ring over `keys` whose current key the test moves; it records every call's scope.
#[derive(Default)]
pub struct Ring {
    keys: Mutex<HashMap<String, [u8; 32]>>,
    current: Mutex<String>,
    pub current_calls: Mutex<Vec<ScopeShape>>,
    pub by_id_calls: Mutex<Vec<ScopeShape>>,
}

impl Ring {
    pub fn new(keys: &[(&str, [u8; 32])], first: &str) -> Arc<Self> {
        let ring = Self::default();
        for (id, key) in keys {
            ring.set(id, *key);
        }
        ring.use_key(first);
        Arc::new(ring)
    }

    /// A ring of one key, `k1`.
    pub fn one() -> Arc<Self> {
        Self::new(&[("k1", key(1))], "k1")
    }

    pub fn set(&self, id: &str, key: [u8; 32]) {
        self.keys.lock().expect("unpoisoned").insert(id.to_owned(), key);
    }

    /// Takes the key `id` out of the ring and returns it.
    pub fn remove(&self, id: &str) -> Option<[u8; 32]> {
        self.keys.lock().expect("unpoisoned").remove(id)
    }

    pub fn use_key(&self, id: &str) {
        *self.current.lock().expect("unpoisoned") = id.to_owned();
    }

    pub fn current_scopes(&self) -> Vec<ScopeShape> {
        self.current_calls.lock().expect("unpoisoned").clone()
    }

    pub fn by_id_scopes(&self) -> Vec<ScopeShape> {
        self.by_id_calls.lock().expect("unpoisoned").clone()
    }
}

impl KeyRing for Ring {
    fn current<'a>(&'a self, scope: &'a ScopeShape) -> BoxFuture<'a, Result<CurrentKey, BoxError>> {
        self.current_calls.lock().expect("unpoisoned").push(scope.clone());
        let id = self.current.lock().expect("unpoisoned").clone();
        let key = self.keys.lock().expect("unpoisoned").get(&id).copied();
        let current =
            key.map(|key| CurrentKey::new(&id, key)).ok_or_else(|| format!("no key {id}"));
        future::ready(current.map_err(BoxError::from)).boxed()
    }

    fn by_id<'a>(
        &'a self,
        id: &'a str,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Option<[u8; 32]>, BoxError>> {
        self.by_id_calls.lock().expect("unpoisoned").push(scope.clone());
        future::ready(Ok(self.keys.lock().expect("unpoisoned").get(id).copied())).boxed()
    }
}

/// A key ring whose `current` rejects and which holds no key.
pub struct Broken;

impl KeyRing for Broken {
    fn current<'a>(&'a self, _: &'a ScopeShape) -> BoxFuture<'a, Result<CurrentKey, BoxError>> {
        future::ready(Err("vault down".into())).boxed()
    }

    fn by_id<'a>(
        &'a self,
        _: &'a str,
        _: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Option<[u8; 32]>, BoxError>> {
        future::ready(Ok(None)).boxed()
    }
}

/// A test key, distinct for each `seed`.
pub fn key(seed: u8) -> [u8; 32] {
    std::array::from_fn(|index| seed.wrapping_mul(97).wrapping_add((index as u8).wrapping_mul(13)))
}

/// The bytes of a hex text.
pub fn hex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|index| u8::from_str_radix(&text[index..index + 2], 16).expect("hex"))
        .collect()
}

/// The bytes of a strict, unpadded base64url text.
pub fn unbase64url(text: &str) -> Vec<u8> {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let (mut bytes, mut word, mut bits) = (Vec::new(), 0u32, 0);
    for char in text.bytes() {
        let digit = ALPHABET.iter().position(|a| *a == char).expect("base64url");
        word = (word << 6) | digit as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            bytes.push((word >> bits) as u8);
        }
    }
    bytes
}

/// The code of a cipher error, if `error` is one.
pub fn code(error: &BoxError) -> Option<&'static str> {
    error.downcast_ref::<CipherError>().map(CipherError::code)
}

/// The refusal of `result`: `read` when it read, else the cipher error's code, or the error.
pub fn refusal<T>(result: Result<T, BoxError>) -> String {
    match result {
        Ok(_) => "read".to_owned(),
        Err(error) => code(&error).map_or_else(|| error.to_string(), str::to_owned),
    }
}

/// A fixture of `conformance/fixtures/governance`.
pub fn fixture(name: &str) -> Value {
    let path =
        format!("{}/../../conformance/fixtures/governance/{name}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture")).expect("JSON")
}

/// Whether `value`, an envelope or its JSON text, is a `v: 1` envelope whose IV is 12 bytes.
pub fn is_envelope(value: &Value) -> bool {
    let parsed = match value {
        Value::String(text) => serde_json::from_str(text).unwrap_or(Value::Null),
        value => value.clone(),
    };
    let iv = parsed.get("iv").and_then(Value::as_str).map(unbase64url);
    parsed.get("v") == Some(&Value::from(1))
        && parsed.get("kid").is_some_and(Value::is_string)
        && iv.is_some_and(|iv| iv.len() == 12)
}

/// The key id of an envelope or of its JSON text.
pub fn kid_of(value: &Value) -> Option<String> {
    let parsed = match value {
        Value::String(text) => serde_json::from_str(text).ok()?,
        value => value.clone(),
    };
    parsed.get("kid").and_then(Value::as_str).map(str::to_owned)
}
