// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Usage as a wire format reports it: the totals and the detail counts it sends (ADR 0015, §4),
//! and the parts every stream fold yields.

use crate::mapping::errors::{ProviderError, ProviderErrorCode};
use lugos_core::{FinishReason, ModelStreamPart, ReportedUsage, UnifiedFinishReason};
use serde_json::Value;

/// The field `key` of `value` when it is an object; a `null` detail object gives `Null`.
pub(crate) fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}

/// The counts that are numbers, in the order input, output, cached input, cache-write input,
/// reasoning: a count that is absent or `null` is unknown and left out. `None` when neither total
/// is a number.
pub(crate) fn reported_usage(counts: [&Value; 5]) -> Option<ReportedUsage> {
    let [input, output, cached, written, reasoning] = counts.map(Value::as_u64);
    let usage = ReportedUsage {
        input_tokens: input,
        output_tokens: output,
        cached_input_tokens: cached,
        cache_write_input_tokens: written,
        reasoning_tokens: reasoning,
    };
    (input.is_some() || output.is_some()).then_some(usage)
}

/// The `error` part of a failure found in a stream.
pub(crate) fn error_part(error: &ProviderError) -> ModelStreamPart {
    ModelStreamPart::Error { error: error.to_value(), request_sent: None }
}

/// The `error` part of an event that is not JSON.
pub(crate) fn invalid_json(status: u16) -> ModelStreamPart {
    let message = "Invalid JSON in the event stream";
    error_part(&ProviderError::new(ProviderErrorCode::ProviderError, status, message))
}

/// The `finish` part: `unified`, the provider's `raw` word, and the usage.
pub(crate) fn finish(
    unified: UnifiedFinishReason,
    raw: Option<String>,
    usage: Option<ReportedUsage>,
) -> ModelStreamPart {
    ModelStreamPart::Finish { finish_reason: FinishReason { unified, raw }, usage }
}
