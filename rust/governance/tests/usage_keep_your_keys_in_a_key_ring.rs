// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/governance/test/usage/keep-your-keys-in-a-key-ring.test.ts
//!
//! Task: hold the keys that seal stored content in your own key ring, one key per tenant, read at
//! every operation.

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::BoxError;
use lugos_governance::{CurrentKey, Envelope, KeyRing};
use lugos_hitl::ScopeShape;
use std::collections::HashMap;

/// Your keys: raw 32-byte AES-256-GCM keys by id, from your vault or key management service.
struct TenantKeys(HashMap<String, [u8; 32]>);

impl KeyRing for TenantKeys {
    // Choose by tenant or by key id, never by record labels: a record may be read through a view
    // of another subject. Deleting a tenant's key makes its sealed records unreadable.
    fn current<'a>(&'a self, scope: &'a ScopeShape) -> BoxFuture<'a, Result<CurrentKey, BoxError>> {
        let id = format!("{}-1", scope.tenant.as_deref().unwrap_or("A"));
        let current = match self.0.get(&id) {
            Some(key) => Ok(CurrentKey::new(&id, *key)),
            None => Err(format!("no key for {id}").into()),
        };
        future::ready(current).boxed()
    }

    fn by_id<'a>(
        &'a self,
        id: &'a str,
        _: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Option<[u8; 32]>, BoxError>> {
        future::ready(Ok(self.0.get(id).copied())).boxed()
    }
}

/// given one AES-GCM 256-bit key per tenant, when the ring is asked for the current key and a key
/// by id, then it answers from the scope and the key id only
#[test]
fn keep_your_keys_in_a_key_ring() {
    let keys = HashMap::from([("A-1".to_owned(), [1; 32]), ("B-1".to_owned(), [2; 32])]);
    let ring = TenantKeys(keys);

    let current = block_on(ring.current(&ScopeShape::tenant("B"))).expect("a key");
    assert_eq!(current.id, "B-1");
    assert_eq!(block_on(ring.by_id("A-1", &ScopeShape::default())).expect("read"), Some([1; 32]));
    assert_eq!(block_on(ring.by_id("C-1", &ScopeShape::tenant("C"))).expect("read"), None);

    // A sealed value is stored as an envelope: the key id in clear, the IV and the ciphertext.
    let text = r#"{"v":1,"kid":"A-1","iv":"mMdrzmqGhKgzJCpv","ct":"F7PjBXrEkmfJvx1W"}"#;
    let envelope: Envelope = serde_json::from_str(text).expect("an envelope");
    let Envelope { kid, iv, ct, .. } = &envelope;
    assert_eq!((kid.as_str(), iv.len(), ct.len()), ("A-1", 16, 16));
    assert_eq!(serde_json::to_string(&envelope).expect("JSON"), text);
    assert!(serde_json::from_str::<Envelope>(r#"{"v":2,"kid":"A-1","iv":"","ct":""}"#).is_err());
}
