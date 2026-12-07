// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The redaction middleware (ADR 0016, section 9).

use crate::domain::redact::{Redact, redact_messages};
use futures::FutureExt;
use futures::future;
use lugos_core::Middleware;
use std::sync::Arc;

/// A middleware whose `prepare_model` redacts the messages of each model request. Put it last.
#[must_use]
pub fn redaction<C: 'static>(redact: Redact) -> Middleware<C> {
    let mut middleware = Middleware::default();
    middleware.prepare_model = Some(Arc::new(move |_, mut request| {
        request.messages = redact_messages(&request.messages, &*redact).into();
        future::ready(Ok(request)).boxed()
    }));
    middleware
}
