// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The cipher of the encrypting wrappers (ADR 0017, section 7; ADR 0021, section 6): AES-256-GCM
//! through `aes-gcm`, a random 96-bit IV per sealed value drawn from the OS through `getrandom`,
//! and the full 128-bit tag, with associated data binding each ciphertext to its key id, store
//! kind, tenant, record and field. The only file of the workspace that names `aes_gcm`.

use crate::domain::keys::{CipherError, Envelope, bytes_of, envelope_of};
use crate::runtime::keys::{CurrentKey, KeyRing};
use aes_gcm::aead::{Aead, Generate, Payload};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use lugos_core::{BoxError, json_text};
use lugos_hitl::ScopeShape;
use serde_json::json;

/// Where a sealed value belongs: its store kind, record id and field.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Place<'a> {
    pub(crate) kind: &'static str,
    pub(crate) id: &'a str,
    pub(crate) field: &'a str,
}

/// The associated data of `place`: the JSON text of `[1, kid, kind, tenant or null, id, field]`.
fn aad(kid: &str, scope: &ScopeShape, place: Place<'_>) -> String {
    json_text(&json!([1, kid, place.kind, scope.tenant, place.id, place.field]))
}

/// Seals `plaintext`, a JSON text, with the ring's current key for `scope`, bound to `place`.
pub(crate) async fn seal(
    plaintext: &str,
    keys: &dyn KeyRing,
    scope: &ScopeShape,
    place: Place<'_>,
) -> Result<Envelope, BoxError> {
    let CurrentKey { id, key } = keys.current(scope).await?;
    let iv = Nonce::try_generate().map_err(|_| "the OS random source gave no IV")?;
    let aad = aad(&id, scope, place);
    let payload = Payload { msg: plaintext.as_bytes(), aad: aad.as_bytes() };
    let sealed = Aes256Gcm::new(&key.into())
        .encrypt(&iv, payload)
        .map_err(|_| "the value is too long to seal")?;
    Ok(Envelope::new(id, &iv, &sealed))
}

/// The JSON text sealed in `sealed`, an envelope or its JSON text, once authenticated against
/// `place`: `store_key_unavailable` when the ring has no key for its id, `store_decrypt_failed`
/// for anything that does not open, never a plaintext.
pub(crate) async fn open(
    sealed: &serde_json::Value,
    keys: &dyn KeyRing,
    scope: &ScopeShape,
    place: Place<'_>,
) -> Result<String, BoxError> {
    let at = format!("the sealed {} of {} record {}", place.field, place.kind, place.id);
    let failed = || CipherError::DecryptFailed(format!("{at} failed to open"));
    let envelope = envelope_of(sealed).ok_or_else(failed)?;
    let Some(key) = keys.by_id(&envelope.kid, scope).await? else {
        let kid = &envelope.kid;
        return Err(CipherError::KeyUnavailable(format!("no key {kid} opens {at}")).into());
    };
    let iv = bytes_of(&envelope.iv).ok_or_else(failed)?;
    let iv = Nonce::try_from(iv.as_slice()).map_err(|_| failed())?;
    let ct = bytes_of(&envelope.ct).ok_or_else(failed)?;
    let aad = aad(&envelope.kid, scope, place);
    let payload = Payload { msg: &ct, aad: aad.as_bytes() };
    let opened = Aes256Gcm::new(&key.into()).decrypt(&iv, payload).map_err(|_| failed())?;
    Ok(String::from_utf8(opened).map_err(|_| failed())?)
}
